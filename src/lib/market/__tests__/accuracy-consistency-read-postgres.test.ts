// NH-03B — accuracy & consistency đọc trên Postgres THẬT (PGlite) với migration 0037.
// Khoá các bất biến: selected set dùng chung, capped/uncapped, boundary riêng
// từng (symbol, side), row trùng logged_at phân biệt bằng id, selected rỗng,
// boundary không làm tăng snapshot, latency tách trạng thái và reference-only.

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

// Reference-only: NH-03B không được gọi read model track record.
const readTrackRecordMock = jest.fn(() => {
  throw new Error("NH-03B không được query track record");
});
jest.mock("@/lib/backtest/track-record-read", () => ({
  get readTrackRecord() {
    return readTrackRecordMock;
  },
}));

import { readAccuracyConsistency } from "../accuracy-consistency-read";
import { CANDLE_ALIGNMENT_NOTE, ENTRY_AWARE_REFERENCE_PATH } from "../accuracy-consistency";
import { GAP_ASSUMPTION_HOURS, GAP_BUCKETS } from "../prediction-quality";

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
  readTrackRecordMock.mockClear();
  await client.query("DELETE FROM radar_bias_outcome");
  await client.query("DELETE FROM radar_bias_log");
});

async function insertLog(input: {
  symbol: string;
  side?: string;
  bias?: string;
  at: number;
  regime?: string | null;
  engineVersion?: string;
}): Promise<number> {
  const result = await client.query<{ id: number | string }>(
    `INSERT INTO radar_bias_log
       (logged_at, symbol, side, price, bias, score, entry_quality, regime, engine_version)
     VALUES ($1, $2, $3, 100, $4, 60, 55, $5, $6)
     RETURNING id`,
    [
      new Date(input.at).toISOString(),
      input.symbol,
      input.side ?? "gainer",
      input.bias ?? "continuation",
      input.regime ?? null,
      input.engineVersion ?? "v1",
    ]
  );
  return Number(result.rows[0].id);
}

async function insertOutcome(input: {
  logId: number;
  horizon: string;
  computedAt: number;
  closePct: number | null;
  win?: boolean | null;
  relativePct?: number | null;
  mfePct?: number | null;
  maePct?: number | null;
}): Promise<void> {
  await client.query(
    `INSERT INTO radar_bias_outcome
       (log_id, horizon, computed_at, close_pct, win, relative_pct, mfe_pct, mae_pct)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.logId,
      input.horizon,
      new Date(input.computedAt).toISOString(),
      input.closePct,
      input.win ?? null,
      input.relativePct ?? null,
      input.mfePct ?? null,
      input.maePct ?? null,
    ]
  );
}

describe("NH-03B accuracy consistency — Postgres thật", () => {
  test("capped: selected đúng 3 row khi trùng logged_at, boundary riêng stream, mọi metric cùng tập", async () => {
    const since = NOW - DAY;
    // Row biên trước cửa sổ cho stream CAP3.
    await insertLog({
      symbol: "CAP3",
      bias: "continuation",
      at: since - 5 * HOUR,
    });

    const sameAt = NOW - 1 * HOUR;
    const ids: Record<string, number> = {};
    for (const symbol of ["CAP1", "CAP2", "CAP3", "CAP4", "CAP5"]) {
      ids[symbol] = await insertLog({ symbol, bias: "continuation", at: sameAt });
    }
    // Outcome cho CẢ 5 row: metric directional phải chỉ đếm 3 row trong selected set.
    for (const symbol of ["CAP1", "CAP2", "CAP3", "CAP4", "CAP5"]) {
      await insertOutcome({
        logId: ids[symbol],
        horizon: "1h",
        computedAt: sameAt + HOUR + 10 * 60_000,
        closePct: 1,
        win: true,
      });
    }

    const payload = await readAccuracyConsistency({ days: 1, now: NOW, maxLogRows: 3 });

    expect(payload.window).toMatchObject({
      days: 1,
      rowsTotal: 5,
      rowsScanned: 3,
      capped: true,
      basis: "capped",
      boundaryRows: 1,
    });
    expect(payload.capped).toBe(true);

    // Boundary không làm tăng snapshot count.
    expect(payload.pseudoReplication.snapshots).toBe(3);

    // Directional chỉ đếm 3 row selected (CAP3, CAP4, CAP5), không phải 5.
    const biasRow = payload.directional.byHorizonBias.find(
      (row) => row.horizon === "1h" && row.key === "continuation"
    );
    expect(biasRow).toMatchObject({
      nWithClose: 3,
      nDirectional: 3,
      wins: 3,
      winRatePct: 100,
    });
    expect(payload.directionalVsEntryAware.directionalSummary.find((r) => r.horizon === "1h")).toEqual({
      horizon: "1h",
      nWithClose: 3,
      nDirectional: 3,
      wins: 3,
    });

    // Gap dùng boundary của CAP3: 28 giờ từ boundary tới snapshot CAP3.
    expect(payload.pseudoReplication.gapDistribution).toMatchObject({
      n: 1,
      minSeconds: (28 * HOUR) / 1000,
      maxSeconds: (28 * HOUR) / 1000,
      boundaryRowsUsed: 1,
    });

    // G = 72h: boundary nối liền với CAP3 (28h <= 72h) → 1 episode bắt đầu trước cửa sổ.
    const g72 = payload.pseudoReplication.episodesByG.find((row) => row.gapHours === 72);
    expect(g72).toMatchObject({
      snapshotsInWindow: 3,
      episodesTouchingWindow: 3,
      episodesStartedInWindow: 2,
      episodesStartedBeforeWindow: 1,
      episodeToSnapshotRatio: 1,
    });
  });

  test("uncapped: boundary lấy row gần nhất trước since cho từng stream, nhiều stream khác nhau", async () => {
    const since = NOW - DAY;
    // Stream BTC/gainer: boundary cách 10 phút trước since.
    await insertLog({ symbol: "BTC", side: "gainer", at: since - 10 * 60_000 });
    await insertLog({ symbol: "BTC", side: "gainer", at: since + 20 * 60_000 }); // gap 30m
    await insertLog({ symbol: "BTC", side: "gainer", at: since + 80 * 60_000 }); // gap 60m
    // Stream ETH/gainer: boundary cách 2 giờ trước since.
    await insertLog({ symbol: "ETH", side: "gainer", at: since - 2 * HOUR });
    await insertLog({ symbol: "ETH", side: "gainer", at: since + 30 * 60_000 }); // gap 2.5h
    // Stream BTC/loser: không có boundary.
    await insertLog({ symbol: "BTC", side: "loser", at: since + 40 * 60_000 });

    const payload = await readAccuracyConsistency({ days: 1, now: NOW });

    expect(payload.window).toMatchObject({
      rowsTotal: 4,
      rowsScanned: 4,
      capped: false,
      basis: "full",
      boundaryRows: 2,
    });
    expect(payload.pseudoReplication.snapshots).toBe(4);
    expect(payload.pseudoReplication.gapDistribution).toMatchObject({
      n: 3,
      minSeconds: 1_800,
      maxSeconds: 9_000,
      boundaryRowsUsed: 2,
    });

    // G = 1h: BTC/gainer boundary nối liền (30m <= 1h) → 1 episode tiếp nối từ biên.
    // ETH/gainer gap 2.5h > 1h → episode mới trong cửa sổ. BTC/loser bắt đầu trong cửa sổ.
    const g1 = payload.pseudoReplication.episodesByG.find((row) => row.gapHours === 1);
    expect(g1).toMatchObject({
      snapshotsInWindow: 4,
      episodesTouchingWindow: 3,
      episodesStartedInWindow: 2,
      episodesStartedBeforeWindow: 1,
    });
    expect(payload.pseudoReplication.episodesByG.map((row) => row.gapHours)).toEqual([
      ...GAP_ASSUMPTION_HOURS,
    ]);
  });

  test("directional: mẫu số riêng, neutral loại khỏi win rate, giữ nhóm unknown", async () => {
    const at = NOW - 2 * HOUR;
    const a = await insertLog({
      symbol: "AAA",
      bias: "continuation",
      regime: "risk-on",
      engineVersion: "v2",
      at,
    });
    const b = await insertLog({
      symbol: "BBB",
      bias: "continuation",
      regime: null,
      engineVersion: "v2",
      at,
    });
    const c = await insertLog({
      symbol: "CCC",
      bias: "neutral",
      side: "unusual",
      regime: "risk-off",
      engineVersion: "",
      at,
    });

    await insertOutcome({
      logId: a,
      horizon: "1h",
      computedAt: at + HOUR,
      closePct: 2,
      win: true,
      relativePct: 1,
      mfePct: 3,
      maePct: -1,
    });
    await insertOutcome({
      logId: b,
      horizon: "1h",
      computedAt: at + HOUR,
      closePct: -1,
      win: false,
      relativePct: -0.5,
      mfePct: 0.5,
      maePct: -2,
    });
    await insertOutcome({
      logId: c,
      horizon: "1h",
      computedAt: at + HOUR,
      closePct: 0.5,
      win: null,
    });

    const payload = await readAccuracyConsistency({ days: 1, now: NOW });

    const continuation = payload.directional.byHorizonBias.find(
      (row) => row.horizon === "1h" && row.key === "continuation"
    );
    const neutral = payload.directional.byHorizonBias.find(
      (row) => row.horizon === "1h" && row.key === "neutral"
    );
    expect(continuation).toMatchObject({
      nWithClose: 2,
      nDirectional: 2,
      wins: 1,
      winRatePct: 50,
      avgReturnPct: 0.5,
    });
    // Neutral: có close_pct (nWithClose) nhưng win null → nDirectional 0, win rate null.
    expect(neutral).toMatchObject({
      nWithClose: 1,
      nDirectional: 0,
      wins: 0,
      winRatePct: null,
      avgReturnPct: 0.5,
    });

    // Regime null → nhóm unknown; engine rỗng → nhóm unknown.
    const regimeUnknown = payload.directional.byHorizonRegime.find(
      (row) => row.horizon === "1h" && row.key === "unknown"
    );
    expect(regimeUnknown).toMatchObject({ nWithClose: 1, nDirectional: 1 });
    const engineUnknown = payload.directional.byHorizonEngine.find(
      (row) => row.horizon === "1h" && row.key === "unknown"
    );
    expect(engineUnknown).toMatchObject({ nWithClose: 1, nDirectional: 0 });

    // Side breakdown: unusual (neutral) và gainer.
    const unusual = payload.directional.byHorizonSide.find(
      (row) => row.horizon === "1h" && row.key === "unusual"
    );
    expect(unusual).toMatchObject({ nWithClose: 1, nDirectional: 0 });

    // Summary directional dùng tổng đúng: nWithClose 3, nDirectional 2, wins 1.
    expect(
      payload.directionalVsEntryAware.directionalSummary.find((r) => r.horizon === "1h")
    ).toEqual({ horizon: "1h", nWithClose: 3, nDirectional: 2, wins: 1 });
  });

  test("latency: tách RECORDED_UNVERIFIED, INCOMPLETE, PENDING đã trưởng thành và IMMATURE", async () => {
    // A: outcome 1h close_pct khác null, latency 1h30m → excess 30m (< 1h).
    const a = await insertLog({ symbol: "A", at: NOW - 2 * HOUR });
    await insertOutcome({
      logId: a,
      horizon: "1h",
      computedAt: NOW - 2 * HOUR + HOUR + 30 * 60_000,
      closePct: 1,
      win: true,
    });
    // E: outcome 1h close_pct khác null, latency 3h → excess 2h (> 1h, < 6h).
    const e = await insertLog({ symbol: "E", at: NOW - 4 * HOUR });
    await insertOutcome({
      logId: e,
      horizon: "1h",
      computedAt: NOW - 4 * HOUR + 3 * HOUR,
      closePct: 1,
      win: false,
    });
    // B: outcome 1h close_pct null → INCOMPLETE, latency 1h10m.
    const b = await insertLog({ symbol: "B", at: NOW - 2 * HOUR });
    await insertOutcome({
      logId: b,
      horizon: "1h",
      computedAt: NOW - 2 * HOUR + 70 * 60_000,
      closePct: null,
    });
    // C: không có outcome, đã qua 1h và 4h, chưa qua 24h → PENDING overdue ở 1h/4h.
    await insertLog({ symbol: "C", at: NOW - 5 * HOUR });
    // D: không có outcome, chưa qua 1h → IMMATURE, không tính overdue.
    await insertLog({ symbol: "D", at: NOW - 30 * 60_000 });

    const payload = await readAccuracyConsistency({ days: 1, now: NOW });

    const recorded1h = payload.latency.recordedUnverified.find((r) => r.horizon === "1h");
    expect(recorded1h).toMatchObject({
      horizon: "1h",
      n: 2,
      minSeconds: 5_400,
      medianSeconds: 8_100,
      maxSeconds: 10_800,
      excessMinSeconds: 1_800,
      excessMedianSeconds: 4_500,
      excessMaxSeconds: 7_200,
    });
    expect(recorded1h?.lateCounts).toEqual([
      { thresholdHours: 1, excessSeconds: 3600, count: 1 },
      { thresholdHours: 6, excessSeconds: 21600, count: 0 },
      { thresholdHours: 24, excessSeconds: 86400, count: 0 },
    ]);

    // INCOMPLETE đo riêng, không gộp vào recordedUnverified.
    expect(payload.latency.incomplete.find((r) => r.horizon === "1h")).toMatchObject({
      n: 1,
      medianSeconds: 4_200,
      p95Seconds: 4_200,
      maxSeconds: 4_200,
    });
    expect(recorded1h?.n).toBe(2);

    // PENDING đã trưởng thành: C overdue 4h ở horizon 1h, 1h ở horizon 4h.
    // D (immature) không được tính; 24h chưa có row nào trưởng thành.
    expect(payload.latency.overduePending.find((r) => r.horizon === "1h")).toMatchObject({
      n: 1,
      medianOverdueSeconds: 14_400,
      maxOverdueSeconds: 14_400,
    });
    // 4h: C overdue 1h, E vừa đúng horizon (overdue 0s) và chưa có outcome 4h → n 2, trung vị 30 phút.
    expect(payload.latency.overduePending.find((r) => r.horizon === "4h")).toMatchObject({
      n: 2,
      medianOverdueSeconds: 1_800,
      maxOverdueSeconds: 3_600,
    });
    expect(payload.latency.overduePending.find((r) => r.horizon === "24h")?.n).toBe(0);
  });

  test("selected rỗng trả mảng rỗng, không lỗi", async () => {
    await insertLog({ symbol: "OLD", at: NOW - 100 * DAY });

    const payload = await readAccuracyConsistency({ days: 1, now: NOW });

    expect(payload.window).toMatchObject({
      days: 1,
      rowsTotal: 0,
      rowsScanned: 0,
      capped: false,
      boundaryRows: 0,
      basis: "full",
    });
    expect(payload.pseudoReplication.snapshots).toBe(0);
    expect(payload.directional.byHorizonBias).toEqual([]);
    expect(payload.directional.byHorizonSide).toEqual([]);
    expect(payload.directional.byHorizonRegime).toEqual([]);
    expect(payload.directional.byHorizonEngine).toEqual([]);
    expect(payload.latency.recordedUnverified.every((r) => r.n === 0)).toBe(true);
    expect(payload.latency.incomplete.every((r) => r.n === 0)).toBe(true);
    expect(payload.latency.overduePending.every((r) => r.n === 0)).toBe(true);
    expect(payload.latency.topLateSymbols).toEqual([]);
    expect(payload.latency.recordingActivityByDay).toEqual([]);
    expect(payload.pseudoReplication.dominantStreams).toEqual([]);
    expect(payload.pseudoReplication.gapDistribution.n).toBe(0);
    expect(payload.pseudoReplication.gapDistribution.buckets).toHaveLength(GAP_BUCKETS.length);
    expect(payload.pseudoReplication.episodesByG.every((r) => r.episodeToSnapshotRatio === null)).toBe(
      true
    );

    // Reference-only: chỉ tham chiếu track record, không có summary entry-aware mới.
    expect(Object.keys(payload.directionalVsEntryAware).sort()).toEqual([
      "directionalSummary",
      "entryAwareReference",
      "populationNote",
    ]);
    expect(payload.directionalVsEntryAware.entryAwareReference.path).toBe(
      ENTRY_AWARE_REFERENCE_PATH
    );
    expect(payload.definitions.candleAlignmentNote).toBe(CANDLE_ALIGNMENT_NOTE);
    expect(readTrackRecordMock).not.toHaveBeenCalled();
  });
});
