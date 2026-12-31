/**
 * NH-04D.1 — Warning dedup on real PostgreSQL (PGlite).
 *
 * Verifies ON CONFLICT DO NOTHING against the real unique index
 * p6_warnings_dedup_unique on (dedup_key):
 * - first insert succeeds
 * - duplicate dedup_key returns DUPLICATE and logs nothing
 * - a non-conflict DB error returns FAILED and is logged
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";

let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

import { persistWarning, type PersistWarningInput } from "../persistence";

jest.setTimeout(120_000);

const MIGRATION_0030 = readFileSync(
  join(process.cwd(), "drizzle/migrations/0030_add_p6_core_tables.sql"),
  "utf8"
);

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec("CREATE TABLE p6_feature_versions (id SERIAL PRIMARY KEY);");
  await client.exec(MIGRATION_0030);
  mockDbInstance = drizzle(client, { schema });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query("DELETE FROM p6_warnings");
});

const input: PersistWarningInput = {
  entityType: "coin",
  entityId: 242,
  warningType: "HEALTH_IMPROVEMENT",
  severity: "MEDIUM",
  lifecycle: "ACTIVE",
  message: "improvement",
  healthScore: 70,
  previousHealthScore: 60,
  healthDelta: 10,
  regimeState: "STABLE",
  previousRegimeState: "WEAK",
  confidence: 80,
  dedupKey: "coin:242:HEALTH_IMPROVEMENT:2026-10-12T00:00:00.000Z",
  qualityMetadata: null,
  freshnessMetadata: null,
  evidence: null,
  version: {
    algorithm_version: "v1",
    parameter_version: "v1",
    schema_version: "v1",
    config_hash: "hash",
  },
  provenance: {} as PersistWarningInput["provenance"],
  detectionWindow: new Date("2026-10-12T00:00:00Z"),
  detectedAt: new Date("2026-10-12T00:00:00Z"),
  effectiveFrom: new Date("2026-10-12T00:00:00Z"),
};

describe("NH-04D.1 persistWarning dedup — PostgreSQL thật", () => {
  it("duplicate dedup_key is a silent no-op, different key inserts", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const first = await persistWarning(input);
    const duplicate = await persistWarning(input);
    const other = await persistWarning({ ...input, dedupKey: `${input.dedupKey}:other` });

    expect(first.status).toBe("PERSISTED");
    expect(duplicate).toEqual({ status: "DUPLICATE" });
    expect(other.status).toBe("PERSISTED");
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();

    const rows = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM p6_warnings"
    );
    expect(Number(rows.rows[0].count)).toBe(2);
  });

  it("logs and returns FAILED for non-conflict DB errors", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const result = await persistWarning({
      ...input,
      message: null as unknown as string,
    });

    expect(result.status).toBe("FAILED");
    expect(errorSpy).toHaveBeenCalledWith(
      "[P6-Warning] Persistence failure:",
      expect.any(Error)
    );
    errorSpy.mockRestore();
  });
});
