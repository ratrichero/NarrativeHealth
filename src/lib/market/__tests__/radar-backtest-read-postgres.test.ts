// NH-03C — radar backtest read path trên Postgres THẬT (PGlite), migration 0037.
// Khóa các bất biến: chọn tập eligible MỚI NHẤT theo (logged_at DESC, id DESC),
// trả về theo (logged_at ASC, id ASC), tie timestamp phân biệt bằng id,
// rowsTotal/rowsScanned/capped đúng population, cửa sổ since/until, outcome
// không hợp lệ bị loại và hai lần gọi cùng dữ liệu cho cùng payload.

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

import { readRadarBacktest } from "../radar-backtest-read";
import { RADAR_BACKTEST_VERSION } from "../radar-backtest";

jest.setTimeout(120_000);

const MIGRATION_0037 = readFileSync(
  join(process.cwd(), "drizzle/migrations/0037_radar_bias_log.sql"),
  "utf8"
);

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-21T00:00:00Z");

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(MIGRATION_0037);
  mockDbInstance = drizzle(client, { schema });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query("DELETE FROM radar_bias_outcome");
  await client.query("DELETE FROM radar_bias_log");
});

async function insertLog(input: {
  symbol: string;
  side?: string;
  bias?: string;
  at: number;
  score?: number;
  entryQuality?: number;
}): Promise<number> {
  const result = await client.query<{ id: number | string }>(
    `INSERT INTO radar_bias_log
       (logged_at, symbol, side, price, bias, score, entry_quality)
     VALUES ($1, $2, $3, 100, $4, $5, $6)
     RETURNING id`,
    [
      new Date(input.at).toISOString(),
      input.symbol,
      input.side ?? "gainer",
      input.bias ?? "continuation",
      input.score ?? 60,
      input.entryQuality ?? 55,
    ]
  );
  return Number(result.rows[0].id);
}

async function insertOutcome(input: {
  logId: number;
  horizon?: string;
  closePct: number | null;
  win?: boolean | null;
}): Promise<void> {
  await client.query(
    `INSERT INTO radar_bias_outcome
       (log_id, horizon, computed_at, close_pct, win)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      input.logId,
      input.horizon ?? "24h",
      new Date(NOW).toISOString(),
      input.closePct,
      input.win === undefined ? true : input.win,
    ]
  );
}

describe("NH-03C radar backtest read — Postgres thật", () => {
  test("capped: giữ row mới nhất, tie theo id DESC, trả về logged_at ASC/id ASC, metadata đúng", async () => {
    // Cũ hơn cửa sổ (days=1 → since = NOW - 24h) và tương lai (until = NOW).
    const oldId = await insertLog({ symbol: "OLD", at: NOW - 25 * HOUR });
    await insertOutcome({ logId: oldId, closePct: 100 });
    const futureId = await insertLog({ symbol: "FUT", at: NOW + HOUR });
    await insertOutcome({ logId: futureId, closePct: 200 });

    const a = await insertLog({ symbol: "A", at: NOW - 3 * HOUR });
    await insertOutcome({ logId: a, closePct: 1 });
    const b = await insertLog({ symbol: "B", at: NOW - 2 * HOUR });
    await insertOutcome({ logId: b, closePct: 2 });

    // Ba row cùng logged_at: id tăng dần C < D < E. Cap 3 → giữ E, D, C.
    const sameAt = NOW - HOUR;
    const c = await insertLog({ symbol: "C", at: sameAt });
    await insertOutcome({ logId: c, closePct: 3 });
    const d = await insertLog({ symbol: "D", at: sameAt });
    await insertOutcome({ logId: d, closePct: 4 });
    const e = await insertLog({ symbol: "E", at: sameAt });
    await insertOutcome({ logId: e, closePct: 5 });

    // Outcome không hợp lệ — không vào rowsTotal/rowsScanned.
    const nullWin = await insertLog({ symbol: "NW", at: NOW - 30 * 60_000 });
    await insertOutcome({ logId: nullWin, closePct: 10, win: null });
    const nullClose = await insertLog({ symbol: "NC", at: NOW - 30 * 60_000 });
    await insertOutcome({ logId: nullClose, closePct: null, win: true });
    const wrongHorizon = await insertLog({ symbol: "WH", at: NOW - 30 * 60_000 });
    await insertOutcome({ logId: wrongHorizon, horizon: "1h", closePct: 50 });

    const payload = await readRadarBacktest({
      days: 1,
      horizon: "24h",
      now: NOW,
      maxRows: 3,
    });

    expect(payload.version).toBe(RADAR_BACKTEST_VERSION);
    expect(payload.version).toBe("radar-backtest-v2");
    expect(payload.window).toEqual({
      since: new Date(NOW - 24 * HOUR).toISOString(),
      until: new Date(NOW).toISOString(),
      basis: "newest-first (logged_at DESC, id DESC)",
      limit: 3,
      rowsTotal: 5,
      rowsScanned: 3,
      capped: true,
      oldestSelected: new Date(sameAt).toISOString(),
      newestSelected: new Date(sameAt).toISOString(),
    });
    // Chỉ C, D, E được dùng → basket = 3 + 4 + 5.
    expect(payload.basket.picks).toBe(3);
    expect(payload.basket.totalPct).toBe(12);
    expect(payload.basket.avgPct).toBe(4);
    expect(payload.actionablePicks).toBe(3);
    expect(payload.verdict).toBe("insufficient");
    expect(payload.random).toBeNull();
  });

  test("chọn đúng row mới nhất khi khác timestamp; dưới trần thì không capped", async () => {
    const one = await insertLog({ symbol: "ONE", at: NOW - 2 * HOUR });
    await insertOutcome({ logId: one, closePct: 10 });
    const two = await insertLog({ symbol: "TWO", at: NOW - HOUR });
    await insertOutcome({ logId: two, closePct: 20 });
    const three = await insertLog({ symbol: "THREE", at: NOW });
    await insertOutcome({ logId: three, closePct: 30 });

    const capped = await readRadarBacktest({
      days: 1,
      horizon: "24h",
      now: NOW,
      maxRows: 2,
    });
    expect(capped.window.rowsTotal).toBe(3);
    expect(capped.window.rowsScanned).toBe(2);
    expect(capped.window.capped).toBe(true);
    expect(capped.window.oldestSelected).toBe(new Date(NOW - HOUR).toISOString());
    expect(capped.window.newestSelected).toBe(new Date(NOW).toISOString());
    expect(capped.basket.picks).toBe(2);
    expect(capped.basket.totalPct).toBe(50);
    expect(capped.basket.avgPct).toBe(25);

    const full = await readRadarBacktest({
      days: 1,
      horizon: "24h",
      now: NOW,
      maxRows: 10,
    });
    expect(full.window.rowsTotal).toBe(3);
    expect(full.window.rowsScanned).toBe(3);
    expect(full.window.capped).toBe(false);
    expect(full.window.oldestSelected).toBe(new Date(NOW - 2 * HOUR).toISOString());
    expect(full.window.newestSelected).toBe(new Date(NOW).toISOString());
    expect(full.basket.picks).toBe(3);
    expect(full.basket.totalPct).toBe(60);
    expect(full.basket.avgPct).toBe(20);
  });

  test("rỗng: rowsTotal/rowsScanned = 0, capped false, oldest/newest null", async () => {
    const payload = await readRadarBacktest({ days: 7, horizon: "24h", now: NOW });
    expect(payload.window).toMatchObject({
      rowsTotal: 0,
      rowsScanned: 0,
      capped: false,
      oldestSelected: null,
      newestSelected: null,
      limit: 60000,
    });
    expect(payload.basket.picks).toBe(0);
    expect(payload.verdict).toBe("insufficient");
  });

  test("hai lần gọi cùng dữ liệu → cùng payload, kể cả random baseline", async () => {
    // 12 actionable row qua 2 ngày, có tie timestamp để kiểm thứ tự xác định.
    for (let day = 0; day < 2; day += 1) {
      for (let index = 0; index < 6; index += 1) {
        const at = NOW - (day + 1) * 24 * HOUR + index * HOUR;
        const id = await insertLog({
          symbol: `S${day}${index}`,
          at,
          bias: "continuation",
          score: 70,
          entryQuality: 60,
        });
        await insertOutcome({ logId: id, closePct: index + 1 + day });
      }
    }

    const first = await readRadarBacktest({ days: 3, horizon: "24h", now: NOW });
    const second = await readRadarBacktest({ days: 3, horizon: "24h", now: NOW });

    expect(first.actionablePicks).toBe(12);
    expect(first.random).not.toBeNull();
    expect(second).toEqual(first);
    expect(first.window.capped).toBe(false);
    expect(first.window.rowsTotal).toBe(12);
    expect(first.window.rowsScanned).toBe(12);
  });
});
