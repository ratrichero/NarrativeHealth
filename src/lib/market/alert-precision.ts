// RADAR-ALERT-PRECISION — "alert đã gửi Telegram đúng bao nhiêu phần trăm?".
//
// Khác `bias-review` (precision của các row đủ ngưỡng actionable 55/40):
// module này đo ĐÚNG những alert đã gửi: outbox `channel=telegram, status=SENT`
// JOIN `radar_bias_log` (qua `bias_log_id` đã lưu sẵn) JOIN `radar_bias_outcome`.
//
// Quy tắc đo để không thổi phồng mẫu:
//  - Dedupe theo `bias_log_id`: một tín hiệu gửi nhiều target/kênh tạo nhiều
//    dòng outbox nhưng chỉ là một alert.
//  - Chỉ tính row có `win IS NOT NULL` (outcome đã đo).
//  - State/cluster alert có `bias_log_id = null` → không đo được precision;
//    báo riêng ở `coverage` (số alert gửi nhưng chưa nối được outcome).
//  - Giai đoạn 1 chỉ ĐỌC, không dùng để chặn/đổi ngưỡng gửi.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { wilsonScoreInterval } from "@/lib/stats/wilson";

export const DEFAULT_PRECISION_WINDOW_DAYS = 30;
export const PRECISION_MAX_WINDOW_DAYS = 90;
/** Dưới mẫu này chưa gắn cờ "kém hơn tung đồng xu" (CI quá rộng). */
export const PRECISION_MIN_SAMPLE = 20;
/** Mẫu tối thiểu cho precision alert cụm — cao hơn row để tránh khoá tier quá sớm. */
export const CLUSTER_PRECISION_MIN_SAMPLE = 30;

const TIER_ORDER = ["URGENT", "ACTIONABLE", "WATCH", "UNKNOWN"] as const;
const HORIZON_ORDER = ["1h", "4h", "24h", "3d", "7d"] as const;

export interface AlertPrecisionAggregate {
  tier: string;
  horizon: string;
  n: number;
  wins: number;
  avgEdgePct: number | null;
}

export interface AlertPrecisionCoverage {
  tier: string;
  /** Số alert khác nhau đã gửi Telegram trong cửa sổ (distinct alert_key). */
  sent: number;
  /** Số alert có `bias_log_id` (đo được precision). */
  linked: number;
}

export interface AlertPrecisionCell {
  tier: string;
  horizon: string;
  n: number;
  wins: number;
  hitRate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  avgEdgePct: number | null;
  reliable: boolean;
  /** Đủ mẫu và CI trên < 50% — tín hiệu kém hơn tung đồng xu. */
  belowCoinFlip: boolean;
}

export interface AlertPrecisionSummary {
  windowDays: number;
  cells: AlertPrecisionCell[];
  coverage: AlertPrecisionCoverage[];
  /** Alert cụm: đo từ outcome cụm thật (không trộn với alert row). */
  clusterCells: AlertPrecisionCell[];
  clusterCoverage: AlertPrecisionCoverage[];
}

function tierRank(tier: string): number {
  const index = (TIER_ORDER as readonly string[]).indexOf(tier);
  return index === -1 ? TIER_ORDER.length : index;
}

function horizonRank(horizon: string): number {
  const index = (HORIZON_ORDER as readonly string[]).indexOf(horizon);
  return index === -1 ? HORIZON_ORDER.length : index;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2OrNull(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function summarizeCells(
  aggregates: AlertPrecisionAggregate[],
  minSample: number = PRECISION_MIN_SAMPLE
): AlertPrecisionCell[] {
  const cells: AlertPrecisionCell[] = [];
  for (const cell of aggregates) {
    if (!cell || typeof cell.tier !== "string" || typeof cell.horizon !== "string") continue;
    const n = Number(cell.n);
    if (!Number.isFinite(n) || n <= 0) continue;
    const wins = Math.min(n, Math.max(0, Number(cell.wins) || 0));
    const interval = wilsonScoreInterval(wins, n);
    const reliable = n >= minSample;
    cells.push({
      tier: cell.tier,
      horizon: cell.horizon,
      n,
      wins,
      hitRate: round1((wins / n) * 100),
      ciLow: interval ? round1(interval.low) : null,
      ciHigh: interval ? round1(interval.high) : null,
      avgEdgePct: round2OrNull(cell.avgEdgePct === null ? null : Number(cell.avgEdgePct)),
      reliable,
      belowCoinFlip: reliable && interval !== null && interval.high < 50,
    });
  }
  cells.sort(
    (a, b) =>
      tierRank(a.tier) - tierRank(b.tier) ||
      horizonRank(a.horizon) - horizonRank(b.horizon) ||
      a.tier.localeCompare(b.tier) ||
      a.horizon.localeCompare(b.horizon)
  );
  return cells;
}

function summarizeCoverage(coverage: AlertPrecisionCoverage[]): AlertPrecisionCoverage[] {
  return coverage
    .filter((row) => row && typeof row.tier === "string")
    .map((row) => ({
      tier: row.tier,
      sent: Math.max(0, Math.floor(Number(row.sent) || 0)),
      linked: Math.max(0, Math.floor(Number(row.linked) || 0)),
    }))
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.tier.localeCompare(b.tier));
}

/** Gộp aggregate thô thành precision theo tier × horizon + kèm coverage. */
export function summarizeAlertPrecision(
  aggregates: AlertPrecisionAggregate[],
  coverage: AlertPrecisionCoverage[] = [],
  windowDays = DEFAULT_PRECISION_WINDOW_DAYS,
  clusterAggregates: AlertPrecisionAggregate[] = [],
  clusterCoverage: AlertPrecisionCoverage[] = []
): AlertPrecisionSummary {
  return {
    windowDays,
    cells: summarizeCells(aggregates),
    coverage: summarizeCoverage(coverage),
    clusterCells: summarizeCells(clusterAggregates, CLUSTER_PRECISION_MIN_SAMPLE),
    clusterCoverage: summarizeCoverage(clusterCoverage),
  };
}

/**
 * R2 — tier nào bị precision đo chứng minh kém hơn tung đồng xu (đủ mẫu
 * n≥PRECISION_MIN_SAMPLE và CI trên < 50% ở bất kỳ horizon nào) thì không
 * gửi Telegram nữa. Tier chưa đủ mẫu hoặc CI còn chứa 50% → không khoá
 * (fail-open, tránh cắt oan khi dữ liệu mỏng).
 */
export function suppressedTelegramTiers(
  summary: AlertPrecisionSummary | null | undefined
): Set<string> {
  const suppressed = new Set<string>();
  // Alert row dùng ngưỡng 20; alert cụm dùng ngưỡng riêng 30 (reliable đã tính
  // theo CLUSTER_PRECISION_MIN_SAMPLE) để chưa đủ mẫu thì chưa khoá tier.
  for (const cell of summary?.cells ?? []) {
    if (cell.reliable && cell.belowCoinFlip) suppressed.add(cell.tier);
  }
  for (const cell of summary?.clusterCells ?? []) {
    if (cell.reliable && cell.belowCoinFlip) suppressed.add(cell.tier);
  }
  return suppressed;
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function clampDays(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_PRECISION_WINDOW_DAYS;
  return Math.min(PRECISION_MAX_WINDOW_DAYS, Math.max(1, Math.floor(value)));
}

/** Đọc precision của alert Telegram đã gửi trong `windowDays` ngày gần nhất. */
export async function readAlertPrecision(
  windowDays: unknown = DEFAULT_PRECISION_WINDOW_DAYS
): Promise<AlertPrecisionSummary> {
  const days = clampDays(windowDays);

  const cellResult = await db.execute(sql`
    WITH sent AS (
      SELECT DISTINCT ON (o.bias_log_id) o.bias_log_id, o.tier
      FROM radar_alert_outbox o
      WHERE o.channel = 'telegram'
        AND o.status = 'SENT'
        AND o.bias_log_id IS NOT NULL
        AND o.created_at >= now() - ${days} * interval '1 day'
      ORDER BY o.bias_log_id, o.sent_at ASC NULLS LAST
    )
    SELECT coalesce(s.tier, 'UNKNOWN') AS tier,
           u.horizon,
           count(*)::int AS n,
           sum(CASE WHEN u.win THEN 1 ELSE 0 END)::int AS wins,
           avg(CASE WHEN l.bias IN ('exhaustion', 'breakdown')
                    THEN -u.close_pct ELSE u.close_pct END)::float8 AS avg_edge_pct
    FROM sent s
    JOIN radar_bias_log l ON l.id = s.bias_log_id
    JOIN radar_bias_outcome u ON u.log_id = s.bias_log_id
    WHERE u.win IS NOT NULL
    GROUP BY 1, 2
  `);

  const coverageResult = await db.execute(sql`
    SELECT coalesce(o.tier, 'UNKNOWN') AS tier,
           count(DISTINCT o.alert_key)::int AS sent,
           (count(DISTINCT o.bias_log_id) FILTER (WHERE o.bias_log_id IS NOT NULL))::int AS linked
    FROM radar_alert_outbox o
    WHERE o.channel = 'telegram'
      AND o.status = 'SENT'
      AND o.created_at >= now() - ${days} * interval '1 day'
    GROUP BY 1
  `);

  const aggregates = rowsOf(cellResult).map<AlertPrecisionAggregate>((row) => ({
    tier: String(row.tier ?? "UNKNOWN"),
    horizon: String(row.horizon ?? ""),
    n: Number(row.n ?? 0),
    wins: Number(row.wins ?? 0),
    avgEdgePct:
      row.avg_edge_pct === null || row.avg_edge_pct === undefined
        ? null
        : Number(row.avg_edge_pct),
  }));
  const coverage = rowsOf(coverageResult).map<AlertPrecisionCoverage>((row) => ({
    tier: String(row.tier ?? "UNKNOWN"),
    sent: Number(row.sent ?? 0),
    linked: Number(row.linked ?? 0),
  }));

  // Alert cụm: chỉ đếm tin Telegram SENT thật (digest mang clusterEventKeys)
  // rồi join outcome cụm thật; outcome thiếu member bị loại khỏi precision.
  const clusterCellResult = await db.execute(sql`
    WITH sent_events AS (
      SELECT DISTINCT jsonb_array_elements_text(o.payload->'clusterEventKeys') AS event_key
      FROM radar_alert_outbox o
      WHERE o.channel = 'telegram'
        AND o.status = 'SENT'
        AND o.alert_key LIKE 'cluster-digest|%'
        AND o.payload->'clusterEventKeys' @> '[]'::jsonb
        AND jsonb_typeof(o.payload->'clusterEventKeys') = 'array'
        AND o.created_at >= now() - ${days} * interval '1 day'
    )
    SELECT coalesce(l.tier, 'UNKNOWN') AS tier,
           c.horizon,
           count(*)::int AS n,
           sum(CASE WHEN c.win THEN 1 ELSE 0 END)::int AS wins,
           avg(CASE WHEN l.direction = 'down' THEN -c.avg_return_pct
                    ELSE c.avg_return_pct END)::float8 AS avg_edge_pct
    FROM sent_events s
    JOIN radar_cluster_alert_log l ON l.event_key = s.event_key
    JOIN radar_cluster_alert_outcome c ON c.log_id = l.id
    WHERE c.win IS NOT NULL
      AND c.member_count > 0
      AND c.measured_members = c.member_count
    GROUP BY 1, 2
  `).catch((error) => {
    console.warn(
      "[RADAR-ALERT-PRECISION] không đọc được precision cụm:",
      error instanceof Error ? error.message : error
    );
    return [];
  });

  const clusterCoverageResult = await db.execute(sql`
    WITH sent_events AS (
      SELECT DISTINCT jsonb_array_elements_text(o.payload->'clusterEventKeys') AS event_key
      FROM radar_alert_outbox o
      WHERE o.channel = 'telegram'
        AND o.status = 'SENT'
        AND o.alert_key LIKE 'cluster-digest|%'
        AND o.payload->'clusterEventKeys' @> '[]'::jsonb
        AND jsonb_typeof(o.payload->'clusterEventKeys') = 'array'
        AND o.created_at >= now() - ${days} * interval '1 day'
    )
    SELECT 'CLUSTER' AS tier,
           count(*)::int AS sent,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1
             FROM radar_cluster_alert_log l
             JOIN radar_cluster_alert_outcome c ON c.log_id = l.id
             WHERE l.event_key = s.event_key
               AND c.win IS NOT NULL
               AND c.member_count > 0
               AND c.measured_members = c.member_count
           ))::int AS linked
    FROM sent_events s
  `).catch((error) => {
    console.warn(
      "[RADAR-ALERT-PRECISION] không đọc được coverage cụm:",
      error instanceof Error ? error.message : error
    );
    return [];
  });

  const clusterAggregates = rowsOf(clusterCellResult).map<AlertPrecisionAggregate>((row) => ({
    tier: String(row.tier ?? "UNKNOWN"),
    horizon: String(row.horizon ?? ""),
    n: Number(row.n ?? 0),
    wins: Number(row.wins ?? 0),
    avgEdgePct:
      row.avg_edge_pct === null || row.avg_edge_pct === undefined
        ? null
        : Number(row.avg_edge_pct),
  }));
  const clusterCoverage = rowsOf(clusterCoverageResult).map<AlertPrecisionCoverage>((row) => ({
    tier: String(row.tier ?? "UNKNOWN"),
    sent: Number(row.sent ?? 0),
    linked: Number(row.linked ?? 0),
  }));

  return summarizeAlertPrecision(
    aggregates,
    coverage,
    days,
    clusterAggregates,
    clusterCoverage
  );
}
