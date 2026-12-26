// RADAR-BACKTEST — đọc log + outcome ở MỘT horizon rồi so với basket/random.
//
// Nguồn: `radar_bias_log` (bias, score, entry_quality, side) join
// `radar_bias_outcome` (win, close_pct). Edge đổi dấu theo chiều nhãn để mọi
// bias cùng một nghĩa ("dương = nhãn đúng chiều"). Actionable dùng đúng ngưỡng
// với `meetsActionable`/alert, không phải một định nghĩa thứ hai.
//
// NH-03C: chọn tập eligible MỚI NHẤT theo (logged_at DESC, id DESC) rồi trả về
// theo (logged_at ASC, id ASC). Trước đây ORDER BY logged_at LIMIT 60000 giữ
// row cũ nhất, loại row mới nhất khi vượt trần và không tie-break id. Payload
// công bố `window` để truncation không diễn ra im lặng.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { HORIZONS, type HorizonId } from "./ledger";
import { ACTION_MIN_ENTRY, ACTION_MIN_SCORE } from "./bias-state";
import {
  buildRadarBacktest,
  type RadarBacktestObservation,
  type RadarBacktestResult,
} from "./radar-backtest";

export const RADAR_BACKTEST_DEFAULT_DAYS = 30;
export const RADAR_BACKTEST_MAX_DAYS = 90;
/** Trần dòng đọc — 90 ngày × 3 snapshot/giờ có thể rất lớn; đủ cho một horizon. */
export const RADAR_BACKTEST_MAX_ROWS = 60000;

export function clampBacktestDays(raw: unknown, fallback = RADAR_BACKTEST_DEFAULT_DAYS): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(RADAR_BACKTEST_MAX_DAYS, Math.max(1, Math.floor(value)));
}

export function parseHorizon(raw: unknown, fallback: HorizonId = "24h"): HorizonId {
  const value = String(raw ?? "");
  return HORIZONS.some((horizon) => horizon.id === value) ? (value as HorizonId) : fallback;
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function normalizeMaxRows(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return RADAR_BACKTEST_MAX_ROWS;
  return Math.max(1, Math.floor(value));
}

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export interface RadarBacktestWindow {
  since: string;
  until: string;
  /** Cách chọn tập: row mới nhất trước, tie-break bằng id. */
  basis: "newest-first (logged_at DESC, id DESC)";
  limit: number;
  /** Tổng row eligible trong cửa sổ (sau join + filter outcome), trước LIMIT. */
  rowsTotal: number;
  /** Số row thực sự được dùng để tính backtest. */
  rowsScanned: number;
  capped: boolean;
  oldestSelected: string | null;
  newestSelected: string | null;
}

export interface RadarBacktestPayload extends RadarBacktestResult {
  days: number;
  horizon: HorizonId;
  /** Điều kiện actionable đã áp — công bố để không ai đoán. */
  definition: {
    minScore: number;
    minEntry: number;
    excludeNeutral: true;
  };
  window: RadarBacktestWindow;
  generatedAt: string;
}

export interface RadarBacktestReadOptions {
  days?: unknown;
  horizon?: unknown;
  now?: number;
  /** Chỉ dùng cho test: hạ trần row để kiểm tra capped/tie. Không expose qua API. */
  maxRows?: number;
}

/**
 * Đọc rồi so. Horizon không có outcome nào → kết quả `insufficient` với 0 pick,
 * không throw (admin cần thấy "chưa có dữ liệu" chứ không phải lỗi 500).
 */
export async function readRadarBacktest(
  options: RadarBacktestReadOptions = {}
): Promise<RadarBacktestPayload> {
  const days = clampBacktestDays(options.days);
  const horizon = parseHorizon(options.horizon);
  const now = options.now ?? Date.now();
  const since = new Date(now - days * 86_400_000);
  const until = new Date(now);
  const maxRows = normalizeMaxRows(options.maxRows);

  const result = await db.execute(sql`
    WITH eligible AS (
      SELECT l.id, l.symbol, l.side, l.bias, l.score, l.entry_quality, l.logged_at,
             o.close_pct, o.win
      FROM radar_bias_log l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      WHERE l.logged_at >= ${since}
        AND l.logged_at <= ${until}
        AND o.horizon = ${horizon}
        AND o.win IS NOT NULL
        AND o.close_pct IS NOT NULL
    ),
    totals AS (
      SELECT count(*)::bigint AS rows_total FROM eligible
    ),
    selected AS (
      SELECT e.*
      FROM eligible e
      ORDER BY e.logged_at DESC, e.id DESC
      LIMIT ${maxRows}
    )
    SELECT s.id, s.symbol, s.side, s.bias, s.score, s.entry_quality, s.logged_at,
           s.close_pct, s.win,
           (SELECT rows_total FROM totals) AS rows_total
    FROM selected s
    ORDER BY s.logged_at ASC, s.id ASC
  `);

  const rows = rowsOf(result);
  const rowsScanned = rows.length;
  const parsedTotal = rows.length > 0 ? Number(rows[0].rows_total) : 0;
  const rowsTotal = Number.isFinite(parsedTotal) ? Math.max(0, parsedTotal) : 0;
  const capped = rowsScanned > 0 && rowsTotal > rowsScanned;

  const observations: RadarBacktestObservation[] = rows.map((row) => {
    const bias = String(row.bias ?? "");
    const closePct = Number(row.close_pct);
    const bearish = bias === "exhaustion" || bias === "breakdown";
    const loggedAt =
      row.logged_at instanceof Date ? row.logged_at : new Date(String(row.logged_at));
    const loggedAtMs = loggedAt.getTime();
    const logId = Number(row.id);
    const score = Number(row.score);
    const entryQuality = Number(row.entry_quality);
    return {
      day: Number.isFinite(loggedAtMs)
        ? loggedAt.toISOString().slice(0, 10)
        : String(row.logged_at).slice(0, 10),
      symbol: String(row.symbol ?? ""),
      bias,
      actionable:
        bias !== "neutral" &&
        Number.isFinite(score) &&
        Number.isFinite(entryQuality) &&
        score >= ACTION_MIN_SCORE &&
        entryQuality >= ACTION_MIN_ENTRY,
      edgePct: bearish ? -closePct : closePct,
      loggedAtMs: Number.isFinite(loggedAtMs) ? loggedAtMs : undefined,
      logId: Number.isFinite(logId) ? logId : undefined,
    };
  });

  return {
    ...buildRadarBacktest(observations),
    days,
    horizon,
    definition: {
      minScore: ACTION_MIN_SCORE,
      minEntry: ACTION_MIN_ENTRY,
      excludeNeutral: true,
    },
    window: {
      since: since.toISOString(),
      until: until.toISOString(),
      basis: "newest-first (logged_at DESC, id DESC)",
      limit: maxRows,
      rowsTotal,
      rowsScanned,
      capped,
      oldestSelected: isoOrNull(rows[0]?.logged_at),
      newestSelected: isoOrNull(rows[rows.length - 1]?.logged_at),
    },
    generatedAt: new Date(now).toISOString(),
  };
}
