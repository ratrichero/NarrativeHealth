// NH-03A — prediction quality đọc trên Postgres THẬT (PGlite) với migration 0037.
// Khoá các bất biến quan trọng: chọn đúng tập row khi trùng timestamp (ổn định
// theo logged_at, id), coverage theo horizon, trạng thái outcome, gap/episode
// qua row biên, cờ capped/truncated và kẹp 90 ngày.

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

import { readPredictionQuality } from "../prediction-quality-read";
import {
  CAPPED_WARNING,
  GAP_ASSUMPTION_HOURS,
  GAP_BUCKETS,
} from "../prediction-quality";

jest.setTimeout(120_000);

const MIGRATION_0037 = readFileSync(
  join(process.cwd(), "drizzle/migrations/0037_radar_bias_log.sql"),
  "utf8"
);

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-21T00:00:00Z");
const DAY = 86_400_000;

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
}): Promise<number> {
  const result = await client.query<{ id: number | string }>(
    `INSERT INTO radar_bias_log
       (logged_at, symbol, side, price, bias, score, entry_quality)
     VALUES ($1, $2, $3, 100, $4, 60, 55)
     RETURNING id`,
    [
      new Date(input.at).toISOString(),
      input.symbol,
      input.side ?? "gainer",
      input.bias ?? "continuation",
    ]
  );
  return Number(result.rows[0].id);
}

async function insertOutcome(input: {
  logId: number;
  horizon: string;
  computedAt: number;
  closePct: number | null;
}): Promise<void> {
  await client.query(
    `INSERT INTO radar_bias_outcome
       (log_id, horizon, computed_at, close_pct)
     VALUES ($1, $2, $3, $4)`,
    [input.logId, input.horizon, new Date(input.computedAt).toISOString(), input.closePct]
  );
}

describe("NH-03A prediction quality — Postgres thật", () => {
  test("coverage theo horizon, trạng thái outcome, neutral và ưu tiên outcome", async () => {
    // Chưa tới 1h, chưa có outcome.
    await insertLog({ symbol: "IMM", at: NOW - 30 * 60_000 });
    // Đã tới 1h, chưa có outcome → PENDING ở 1h, IMMATURE ở 4h.
    await insertLog({ symbol: "PEND", at: NOW - 2 * HOUR });
    // Neutral có outcome close_pct khác null → RECORDED_UNVERIFIED, được tính coverage.
    const neutralId = await insertLog({
      symbol: "NEUT",
      bias: "neutral",
      at: NOW - 2 * HOUR,
    });
    await insertOutcome({
      logId: neutralId,
      horizon: "1h",
      computedAt: NOW - 1 * HOUR,
      closePct: 2.5,
    });
    // Có outcome nhưng close_pct null → INCOMPLETE.
    const nullId = await insertLog({
      symbol: "NULLC",
      bias: "exhaustion",
      at: NOW - 2 * HOUR,
    });
    await insertOutcome({
      logId: nullId,
      horizon: "1h",
      computedAt: NOW - 1 * HOUR,
      closePct: null,
    });
    // Timestamp chưa tới horizon nhưng đã có outcome → xét outcome trước, không IMMATURE.
    const earlyId = await insertLog({ symbol: "EARLY", at: NOW - 10 * 60_000 });
    await insertOutcome({
      logId: earlyId,
      horizon: "1h",
      computedAt: NOW,
      closePct: 1,
    });

    const payload = await readPredictionQuality({ days: 30, now: NOW });
    const h1 = payload.coverage.horizons.find((row) => row.horizon === "1h");
    const h4 = payload.coverage.horizons.find((row) => row.horizon === "4h");

    expect(h1).toEqual({
      horizon: "1h",
      hours: 1,
      total: 5,
      immature: 1,
      pending: 1,
      matured: 4,
      withOutcome: 3,
      recordedUnverified: 2,
      incomplete: 1,
      coverageRate: 0.75,
      closePctNullRate: 0.3333,
    });

    // 4h: chưa row nào có outcome, tất cả chưa tới hạn → immature, mẫu số 0.
    expect(h4).toMatchObject({
      horizon: "4h",
      total: 5,
      immature: 5,
      pending: 0,
      matured: 0,
      withOutcome: 0,
      coverageRate: null,
      closePctNullRate: null,
    });

    // Neutral đóng góp vào withOutcome (3 = neutral + early + outcome close null).
    expect(h1?.withOutcome).toBe(3);

    // ERROR không suy ra được từ DB hiện có.
    expect(payload.coverage.error).toMatchObject({
      derivable: false,
      count: null,
    });
    expect(payload.definitions.errorStatus.status).toBe("ERROR");
  });

  test("độ trễ logged_at → computed_at theo horizon, kể cả latency âm", async () => {
    const a = await insertLog({ symbol: "LAT1", at: NOW - 2 * HOUR });
    const b = await insertLog({ symbol: "LAT2", at: NOW - 2 * HOUR });
    const c = await insertLog({ symbol: "LAT3", at: NOW - 2 * HOUR });

    // Latency tính từ logged_at tới computed_at (gồm cả horizon 1h):
    // 3900s, 4000s, và -60s (computed_at trước logged_at).
    await insertOutcome({
      logId: a,
      horizon: "1h",
      computedAt: NOW - 2 * HOUR + HOUR + 300_000,
      closePct: 1,
    });
    await insertOutcome({
      logId: b,
      horizon: "1h",
      computedAt: NOW - 2 * HOUR + HOUR + 400_000,
      closePct: 1,
    });
    await insertOutcome({
      logId: c,
      horizon: "1h",
      computedAt: NOW - 2 * HOUR - 60_000,
      closePct: 1,
    });

    const payload = await readPredictionQuality({ days: 30, now: NOW });
    const latency1h = payload.latency.horizons.find((row) => row.horizon === "1h");
    const latency4h = payload.latency.horizons.find((row) => row.horizon === "4h");

    expect(latency1h).toMatchObject({
      horizon: "1h",
      n: 3,
      minSeconds: -60,
      medianSeconds: 3900,
      maxSeconds: 4000,
      negativeCount: 1,
    });
    expect(latency4h).toMatchObject({ horizon: "4h", n: 0, medianSeconds: null });
  });

  test("gap và episode qua row biên trước cửa sổ, tách stream symbol+side", async () => {
    // Cửa sổ 1 ngày: [NOW-24h, NOW].
    const since = NOW - DAY;
    // Row biên TRƯỚC cửa sổ cho stream BTC/gainer (cùng bias).
    await insertLog({
      symbol: "BTC",
      side: "gainer",
      bias: "continuation",
      at: since - 10 * 60_000,
    });
    // Các snapshot trong cửa sổ.
    await insertLog({
      symbol: "BTC",
      side: "gainer",
      bias: "continuation",
      at: since + 20 * 60_000, // gap 30 phút
    });
    await insertLog({
      symbol: "BTC",
      side: "gainer",
      bias: "continuation",
      at: since + 80 * 60_000, // gap 1 giờ
    });
    await insertLog({
      symbol: "BTC",
      side: "gainer",
      bias: "continuation",
      at: since + 200 * 60_000, // gap 2 giờ
    });
    await insertLog({
      symbol: "BTC",
      side: "gainer",
      bias: "exhaustion",
      at: since + 600 * 60_000, // gap 6h40m, đổi bias
    });
    // Stream khác: snapshot đầu tiên, không có row biên.
    await insertLog({
      symbol: "ETH",
      side: "gainer",
      bias: "continuation",
      at: since + 300 * 60_000,
    });
    // Cùng symbol BTC nhưng side khác → stream riêng.
    await insertLog({
      symbol: "BTC",
      side: "loser",
      bias: "continuation",
      at: since + 300 * 60_000,
    });

    const payload = await readPredictionQuality({ days: 1, now: NOW });

    // Gap chỉ tính cặp có snapshot hiện tại trong cửa sổ; cặp đầu dùng row biên.
    expect(payload.window.rowsScanned).toBe(6);
    expect(payload.snapshots.totalRows).toBe(6);
    expect(payload.gaps).toMatchObject({
      n: 4,
      minSeconds: 1_800,
      maxSeconds: 24_000,
      boundaryRowsUsed: 1,
    });
    expect(payload.gaps.buckets.map((bucket) => [bucket.key, bucket.count])).toEqual([
      ["lt-30m", 0],
      ["30m-1h", 1],
      ["1h-2h", 1],
      ["2h-4h", 1],
      ["4h-8h", 1],
      ["8h-24h", 0],
      ["24h-72h", 0],
      ["gt-72h", 0],
    ]);

    const byG = new Map(
      payload.episodeSensitivity.rows.map((row) => [row.gapHours, row])
    );
    // G = 1h: boundary BTC/gainer là 1 episode tiếp nối; gap 2h tạo episode mới;
    // đổi bias tạo episode mới. ETH/gainer và BTC/loser là 2 episode bắt đầu trong cửa sổ.
    expect(byG.get(1)).toEqual({
      gapHours: 1,
      snapshotsInWindow: 6,
      episodesTouchingWindow: 5,
      episodesStartedInWindow: 4,
      episodesStartedBeforeWindow: 1,
      avgSnapshotsPerEpisode: 1.2,
    });
    // G = 2h: gap đúng 2h không vượt G → vẫn cùng episode với row biên.
    expect(byG.get(2)).toMatchObject({
      gapHours: 2,
      snapshotsInWindow: 6,
      episodesTouchingWindow: 4,
      episodesStartedInWindow: 3,
      episodesStartedBeforeWindow: 1,
      avgSnapshotsPerEpisode: 1.5,
    });
    // Đủ 7 mức G giả định, không chốt G.
    expect(payload.episodeSensitivity.rows.map((row) => row.gapHours)).toEqual([
      ...GAP_ASSUMPTION_HOURS,
    ]);
  });

  test("capped: chọn đúng maxLogRows row khi nhiều row trùng logged_at, dùng chung một tập", async () => {
    const since = NOW - DAY;
    // Row biên trước cửa sổ cho stream CAP3.
    await insertLog({
      symbol: "CAP3",
      bias: "continuation",
      at: since - 5 * HOUR,
    });
    // 5 row trong cửa sổ, CÙNG logged_at → timestamp một mình không đủ phân biệt.
    const sameAt = NOW - 1 * HOUR;
    for (const symbol of ["CAP1", "CAP2", "CAP3", "CAP4", "CAP5"]) {
      await insertLog({ symbol, bias: "continuation", at: sameAt });
    }

    const payload = await readPredictionQuality({ days: 1, now: NOW, maxLogRows: 3 });

    // 5 row trong cửa sổ, chỉ phân tích 3 row mới nhất theo (logged_at DESC, id DESC).
    expect(payload.window).toMatchObject({
      days: 1,
      rowsTotal: 5,
      rowsScanned: 3,
      capped: true,
      basis: "capped",
    });
    expect(payload.capped).toBe(true);
    expect(payload.truncated).toBe(true);
    expect(payload.basis).toBe("capped");
    expect(payload.warning).toBe(CAPPED_WARNING);
    expect(payload.snapshots.totalRows).toBe(3);
    expect(payload.snapshots.bySide).toEqual([{ side: "gainer", count: 3 }]);
    // Tập được chọn là 3 row id cao nhất: CAP3, CAP4, CAP5 (không phải CAP1..3).
    expect(payload.snapshots.byDaySymbolSide.rows.map((row) => row.symbol).sort()).toEqual([
      "CAP3",
      "CAP4",
      "CAP5",
    ]);

    // Coverage cũng dùng đúng tập 3 row đã chọn, không phải toàn bộ 5 row.
    const h1 = payload.coverage.horizons.find((row) => row.horizon === "1h");
    expect(h1).toMatchObject({ total: 3, immature: 0, pending: 3, matured: 3 });

    // Row biên được lấy theo khóa (logged_at, id) nhỏ hơn mốc cắt, không chỉ timestamp.
    expect(payload.gaps.boundaryRowsUsed).toBe(1);
    expect(payload.gaps.n).toBe(1);
    expect(payload.gaps.minSeconds).toBe(28 * HOUR / 1000);
    // Cảnh báo nằm trong limitations khi capped.
    expect(payload.limitations).toContain(CAPPED_WARNING);
  });

  test("cắt danh sách chi tiết không làm tổng snapshot bị cắt", async () => {
    await insertLog({ symbol: "AA", at: NOW - 2 * HOUR });
    await insertLog({ symbol: "BB", at: NOW - 2 * HOUR });

    const payload = await readPredictionQuality({
      days: 1,
      now: NOW,
      maxDailySymbolRows: 1,
    });

    expect(payload.window).toMatchObject({ rowsTotal: 2, rowsScanned: 2, capped: false });
    expect(payload.capped).toBe(false);
    expect(payload.truncated).toBe(true);
    expect(payload.warning).toBeNull();
    expect(payload.snapshots.totalRows).toBe(2);
    expect(payload.snapshots.byDaySide).toHaveLength(1);
    expect(payload.snapshots.byDaySide[0].count).toBe(2);
    expect(payload.snapshots.byDaySymbolSide).toMatchObject({ limit: 1, truncated: true });
    expect(payload.snapshots.byDaySymbolSide.rows).toHaveLength(1);
  });

  test("kẹp tối đa 90 ngày và bảng rỗng trả số 0, rate null", async () => {
    // Row 100 ngày trước không được tính khi yêu cầu 200 ngày (kẹp 90).
    await insertLog({ symbol: "OLD", at: NOW - 100 * DAY });

    const payload = await readPredictionQuality({ days: 200, now: NOW });

    expect(payload.window.days).toBe(90);
    expect(payload.window.since).toBe(new Date(NOW - 90 * DAY).toISOString());
    expect(payload.window).toMatchObject({ rowsTotal: 0, rowsScanned: 0, capped: false });
    expect(payload.basis).toBe("full");
    expect(payload.warning).toBeNull();
    expect(payload.snapshots.totalRows).toBe(0);
    expect(payload.coverage.horizons).toHaveLength(5);
    expect(payload.coverage.horizons.every((row) => row.total === 0 && row.coverageRate === null)).toBe(
      true
    );
    expect(payload.latency.horizons).toHaveLength(5);
    expect(payload.latency.horizons.every((row) => row.n === 0 && row.medianSeconds === null)).toBe(
      true
    );
    expect(payload.gaps.n).toBe(0);
    expect(payload.gaps.buckets).toHaveLength(GAP_BUCKETS.length);
    expect(payload.gaps.buckets.every((bucket) => bucket.count === 0)).toBe(true);
    expect(payload.episodeSensitivity.rows).toHaveLength(GAP_ASSUMPTION_HOURS.length);
    expect(
      payload.episodeSensitivity.rows.every(
        (row) =>
          row.episodesTouchingWindow === 0 &&
          row.episodesStartedInWindow === 0 &&
          row.episodesStartedBeforeWindow === 0 &&
          row.avgSnapshotsPerEpisode === null
      )
    ).toBe(true);
  });

  test("hiệu năng: cửa sổ 30 ngày với 2.000 row hoàn tất và đếm đủ", async () => {
    await client.query(
      `INSERT INTO radar_bias_log
         (logged_at, symbol, side, price, bias, score, entry_quality)
       SELECT $1::timestamptz - (g * interval '18 minutes'),
              'SYM' || (g % 50),
              'gainer',
              100,
              CASE WHEN g % 3 = 0 THEN 'exhaustion' ELSE 'continuation' END,
              60,
              55
       FROM generate_series(1, 2000) AS g`,
      [new Date(NOW - 30_000).toISOString()]
    );

    const started = Date.now();
    const payload = await readPredictionQuality({ days: 30, now: NOW });
    const elapsedMs = Date.now() - started;

    expect(payload.window.rowsTotal).toBe(2_000);
    expect(payload.window.rowsScanned).toBe(2_000);
    expect(payload.snapshots.bySide[0]).toEqual({ side: "gainer", count: 2_000 });
    expect(payload.gaps.n).toBeGreaterThan(0);
    // Ghi lại thời gian chạy trong PGlite (không phải số đo production).
    console.info(`[NH-03A] PGlite 2.000 row / 30 ngày: ${elapsedMs}ms`);
  });
});
