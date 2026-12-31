/**
 * NH-04D.1 — Regime persistence on real PostgreSQL (PGlite over a socket).
 *
 * Verifies with real transactions and multiple pg connections:
 * - transaction rollback: a failure after supersede restores the previous CURRENT row
 * - advisory xact lock: released after the transaction; concurrent writers for the
 *   same entity cannot create two CURRENT rows or duplicate the same identity row
 * - idempotent re-run updates the existing identity row in place
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";

let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

import { persistRegimeState, type PersistRegimeStateInput } from "../persistence";

jest.setTimeout(120_000);

const MIGRATION_0030 = readFileSync(
  join(process.cwd(), "drizzle/migrations/0030_add_p6_core_tables.sql"),
  "utf8"
);

let pg: PGlite;
let server: PGLiteSocketServer;
let pool: Pool;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

function makeInput(overrides: Partial<PersistRegimeStateInput> = {}): PersistRegimeStateInput {
  return {
    entityType: "coin",
    entityId: 7,
    regimeState: "STABLE",
    previousState: "WEAK",
    confidence: 80,
    consecutiveCount: 2,
    healthScore: 65,
    regimeVersion: {
      algorithm_version: "p6-regime-v1",
      parameter_version: "v1",
      schema_version: "v1",
      config_hash: "hash",
    },
    snapshotVersionId: 900,
    provenance: {
      snapshot_version_id: 900,
      calculation_time: new Date("2026-12-28T00:00:00Z"),
    } as unknown as PersistRegimeStateInput["provenance"],
    qualityMetadata: {} as PersistRegimeStateInput["qualityMetadata"],
    freshnessMetadata: {} as PersistRegimeStateInput["freshnessMetadata"],
    calculationTime: new Date("2026-12-28T00:00:00Z"),
    ...overrides,
  };
}

async function seedRegime(row: {
  entityId: number;
  calculationTime: string;
  status: string;
  regimeState?: string;
  snapshotVersionId?: number | null;
}): Promise<number> {
  const result = await pg.query<{ id: number | string }>(
    `INSERT INTO p6_regime_states
       (entity_type, entity_id, regime_type, regime_state, confidence, consecutive_count,
        health_score, algorithm_version, parameter_version, schema_version, config_hash,
        snapshot_version_id, timeframe, provenance, status, calculation_time)
     VALUES ('coin', $1, 'HEALTH', $2, 50, 1,
             60, 'v1', 'v1', 'v1', 'h', $3, 'DAILY', '{}'::jsonb, $4, $5)
     RETURNING id`,
    [
      row.entityId,
      row.regimeState ?? "WEAK",
      row.snapshotVersionId ?? null,
      row.status,
      row.calculationTime,
    ]
  );
  return Number(result.rows[0].id);
}

beforeAll(async () => {
  pg = await PGlite.create();
  await pg.exec("CREATE TABLE p6_feature_versions (id SERIAL PRIMARY KEY);");
  await pg.exec(MIGRATION_0030);
  const port = await freePort();
  server = new PGLiteSocketServer({
    db: pg,
    port,
    host: "127.0.0.1",
    maxConnections: 8,
  });
  await server.start();
  pool = new Pool({
    connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
    max: 6,
  });
  mockDbInstance = drizzle(pool, { schema });
  // Fail fast if the socket server is not reachable.
  await pool.query("SELECT 1");
});

afterAll(async () => {
  await pool?.end();
  await server?.stop();
  await pg?.close();
});

beforeEach(async () => {
  await pg.query("DELETE FROM p6_regime_states");
  await pg.exec(`
    DROP TRIGGER IF EXISTS fail_regime_write ON p6_regime_states;
    DROP TRIGGER IF EXISTS slow_regime_write ON p6_regime_states;
    DROP FUNCTION IF EXISTS fail_regime_write_fn();
    DROP FUNCTION IF EXISTS slow_regime_write_fn();
  `);
});

async function advisoryLockCount(): Promise<number> {
  const result = await pg.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM pg_locks WHERE locktype = 'advisory'"
  );
  return Number(result.rows[0].count);
}

describe("NH-04D.1 persistRegimeState — PostgreSQL thật", () => {
  it("updates the same identity row in place and supersedes other CURRENT rows", async () => {
    const sameIdentity = await seedRegime({
      entityId: 7,
      calculationTime: "2026-12-28T00:00:00Z",
      status: "CURRENT",
    });
    const otherWindow = await seedRegime({
      entityId: 7,
      calculationTime: "2026-12-27T00:00:00Z",
      status: "CURRENT",
    });

    const first = await persistRegimeState(makeInput());
    const second = await persistRegimeState(makeInput({ regimeState: "STRONG" }));

    expect(first).toEqual({ id: sameIdentity });
    expect(second).toEqual({ id: sameIdentity });

    const rows = await pg.query<{ id: number; status: string; regime_state: string }>(
      "SELECT id, status, regime_state FROM p6_regime_states ORDER BY id"
    );
    expect(rows.rows).toHaveLength(2);
    const sameRow = rows.rows.find((r) => Number(r.id) === sameIdentity);
    const otherRow = rows.rows.find((r) => Number(r.id) === otherWindow);
    expect(sameRow).toMatchObject({ status: "CURRENT", regime_state: "STRONG" });
    expect(otherRow).toMatchObject({ status: "SUPERSEDED" });
    expect(await advisoryLockCount()).toBe(0);
  });

  it("inserts one CURRENT row after superseding when no identity row exists", async () => {
    const old = await seedRegime({
      entityId: 8,
      calculationTime: "2026-12-27T00:00:00Z",
      status: "CURRENT",
    });

    const result = await persistRegimeState(makeInput({ entityId: 8 }));

    expect(result).not.toBeNull();
    const current = await pg.query<{ id: number }>(
      "SELECT id FROM p6_regime_states WHERE entity_id = 8 AND status = 'CURRENT'"
    );
    expect(current.rows).toHaveLength(1);
    expect(Number(current.rows[0].id)).toBe(result!.id);
    const superseded = await pg.query<{ id: number }>(
      "SELECT id FROM p6_regime_states WHERE id = $1 AND status = 'SUPERSEDED'",
      [old]
    );
    expect(superseded.rows).toHaveLength(1);
    expect(await advisoryLockCount()).toBe(0);
  });

  it("rolls back the supersede when the following update fails", async () => {
    const identity = await seedRegime({
      entityId: 42,
      calculationTime: "2026-12-28T00:00:00Z",
      status: "CURRENT",
      regimeState: "WEAK",
    });
    const legacyDuplicate = await seedRegime({
      entityId: 42,
      calculationTime: "2026-12-27T00:00:00Z",
      status: "CURRENT",
      regimeState: "STABLE",
    });

    // Fail only the in-place update of the identity row.
    await pg.exec(`
      CREATE FUNCTION fail_regime_write_fn() RETURNS trigger AS $$
      BEGIN
        IF NEW.entity_id = 42 AND OLD.calculation_time = '2026-12-28T00:00:00' THEN
          RAISE EXCEPTION 'injected update failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_regime_write
      BEFORE UPDATE ON p6_regime_states
      FOR EACH ROW EXECUTE FUNCTION fail_regime_write_fn();
    `);

    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const result = await persistRegimeState(
      makeInput({ entityId: 42, regimeState: "STRONG" })
    );
    errorSpy.mockRestore();

    expect(result).toBeNull();
    const rows = await pg.query<{ id: number; status: string; regime_state: string }>(
      "SELECT id, status, regime_state FROM p6_regime_states ORDER BY id"
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.find((r) => Number(r.id) === identity)).toMatchObject({
      status: "CURRENT",
      regime_state: "WEAK",
    });
    // The supersede update rolled back with the failed update.
    expect(rows.rows.find((r) => Number(r.id) === legacyDuplicate)).toMatchObject({
      status: "CURRENT",
      regime_state: "STABLE",
    });
    expect(await advisoryLockCount()).toBe(0);
  });

  it("serializes concurrent writers for the same entity (one CURRENT, one identity row)", async () => {
    // Slow both supersede and insert/update so concurrent transactions overlap.
    await pg.exec(`
      CREATE FUNCTION slow_regime_write_fn() RETURNS trigger AS $$
      BEGIN
        PERFORM pg_sleep(0.05);
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER slow_regime_write
      BEFORE INSERT OR UPDATE ON p6_regime_states
      FOR EACH ROW EXECUTE FUNCTION slow_regime_write_fn();
    `);

    const results = await Promise.all([
      persistRegimeState(makeInput({ entityId: 43, regimeState: "WEAK", confidence: 10 })),
      persistRegimeState(makeInput({ entityId: 43, regimeState: "STABLE", confidence: 50 })),
      persistRegimeState(makeInput({ entityId: 43, regimeState: "STRONG", confidence: 90 })),
      persistRegimeState(makeInput({ entityId: 43, regimeState: "STABLE", confidence: 60 })),
    ]);

    expect(results.every((r) => r !== null)).toBe(true);
    const uniqueIds = new Set(results.map((r) => r!.id));
    expect(uniqueIds.size).toBe(1);

    const identityRows = await pg.query<{ status: string }>(
      "SELECT status FROM p6_regime_states WHERE entity_id = 43 AND calculation_time = '2026-12-28T00:00:00'"
    );
    expect(identityRows.rows).toHaveLength(1);
    const currentRows = await pg.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM p6_regime_states WHERE entity_id = 43 AND status = 'CURRENT'"
    );
    expect(Number(currentRows.rows[0].count)).toBe(1);
    expect(await advisoryLockCount()).toBe(0);
  });
});
