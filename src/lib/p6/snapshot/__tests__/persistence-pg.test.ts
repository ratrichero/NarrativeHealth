/**
 * NH-04D.1 — Snapshot lookback on real PostgreSQL (PGlite).
 *
 * Verifies readSnapshotHistoryUpTo:
 * - takes the newest `limit` windows at or before the current window (not oldest)
 * - excludes future windows
 * - returns rows ordered ASC (oldest → newest)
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

import { readSnapshotHistoryUpTo } from "../persistence";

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
  await client.query("DELETE FROM p6_snapshots");
});

const DAY = 86_400_000;
const START = Date.parse("2025-01-01T00:00:00Z");

async function insertSnapshot(entityId: number, dayIndex: number): Promise<number> {
  const windowEnd = new Date(START + dayIndex * DAY);
  const result = await client.query<{ id: number | string }>(
    `INSERT INTO p6_snapshots
       (entity_type, entity_id, snapshot_type, timeframe, window_end,
        health_score, status, snapshot_algorithm_version, snapshot_parameter_version,
        snapshot_schema_version, snapshot_config_hash, provenance, calculation_time)
     VALUES ('coin', $1, 'COIN_HEALTH', 'DAILY', $2,
             60, 'CURRENT', 'v1', 'v1', 'v1', 'h', '{}'::jsonb, $2)
     RETURNING id`,
    [entityId, windowEnd.toISOString()]
  );
  return Number(result.rows[0].id);
}

describe("NH-04D.1 readSnapshotHistoryUpTo — PostgreSQL thật", () => {
  it("returns 2 and 3 snapshots in ASC order including current window", async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await insertSnapshot(1, i));

    const two = await readSnapshotHistoryUpTo(
      "coin",
      1,
      "COIN_HEALTH",
      new Date(START + 1 * DAY),
      100
    );
    expect(two.map((s) => s.id)).toEqual([ids[0], ids[1]]);

    const three = await readSnapshotHistoryUpTo(
      "coin",
      1,
      "COIN_HEALTH",
      new Date(START + 2 * DAY),
      100
    );
    expect(three.map((s) => s.id)).toEqual(ids);
  });

  it("with 120 windows keeps the newest 100, returned ASC (oldest → newest)", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 120; i++) ids.push(await insertSnapshot(1, i));

    const history = await readSnapshotHistoryUpTo(
      "coin",
      1,
      "COIN_HEALTH",
      new Date(START + 119 * DAY),
      100
    );

    expect(history).toHaveLength(100);
    // Newest 100 = days 20..119, ascending.
    expect(history.map((s) => s.id)).toEqual(ids.slice(20));
    expect(history[0].id).toBe(ids[20]);
    expect(history[history.length - 1].id).toBe(ids[119]);
    for (let i = 1; i < history.length; i++) {
      expect(history[i].windowEnd.getTime()).toBeGreaterThanOrEqual(
        history[i - 1].windowEnd.getTime()
      );
    }
  });

  it("excludes future windows and other entities", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) ids.push(await insertSnapshot(1, i));
    await insertSnapshot(2, 0);

    const history = await readSnapshotHistoryUpTo(
      "coin",
      1,
      "COIN_HEALTH",
      new Date(START + 2 * DAY),
      100
    );

    expect(history.map((s) => s.id)).toEqual(ids.slice(0, 3));
  });
});
