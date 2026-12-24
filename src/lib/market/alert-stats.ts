// RADAR-ALERT-METRICS — thống kê hiệu quả alert trên outbox + bias log sẵn có.
//
// Không tạo bảng đo mới: sent/failed/suppressed đọc thẳng
// `radar_alert_outbox`; detection→delivery lấy `sent_at - radar_bias_log.logged_at`
// (fallback `created_at`); ATR/invalidation nằm trong `radar_bias_outcome` do
// job outcome hiện có tính. Nhờ vậy số liệu alert và số liệu tín hiệu không
// bao giờ lệch nhau.

import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface RadarAlertStatRow {
  tier: string | null;
  status: string;
  sentAt: string | null;
  /** Lúc radar phát hiện (bias_log.logged_at), fallback lúc enqueue. */
  detectedAt: string | null;
}

export interface RadarAlertTierStats {
  tier: string;
  sent: number;
  failed: number;
  suppressed: number;
  pending: number;
}

export interface RadarAlertStats {
  windowDays: number;
  byTier: RadarAlertTierStats[];
  deliverySamples: number;
  /** p95 detection→delivery (giây), null khi chưa có mẫu. */
  deliveryP95Seconds: number | null;
}

/** Percentile nội suy tuyến tính; mảng rỗng → null. */
export function alertPercentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const TIER_ORDER: Record<string, number> = {
  URGENT: 0,
  ACTIONABLE: 1,
  WATCH: 2,
  UNKNOWN: 3,
};

/** Gộp raw row thành thống kê theo tier + p95; hàm thuần để test được. */
export function summarizeRadarAlertStats(
  rows: RadarAlertStatRow[],
  windowDays = 7
): RadarAlertStats {
  const byTier = new Map<string, RadarAlertTierStats>();
  const deliverySeconds: number[] = [];

  for (const row of rows) {
    const tier = row.tier && row.tier.trim() ? row.tier.trim() : "UNKNOWN";
    const stats =
      byTier.get(tier) ?? { tier, sent: 0, failed: 0, suppressed: 0, pending: 0 };

    if (row.status === "SENT") stats.sent += 1;
    else if (row.status === "FAILED") stats.failed += 1;
    else if (row.status === "SUPPRESSED") stats.suppressed += 1;
    else if (row.status === "PENDING") stats.pending += 1;
    byTier.set(tier, stats);

    if (row.status === "SENT" && row.sentAt && row.detectedAt) {
      const seconds = (Date.parse(row.sentAt) - Date.parse(row.detectedAt)) / 1_000;
      if (Number.isFinite(seconds) && seconds >= 0) deliverySeconds.push(seconds);
    }
  }

  const sorted = [...byTier.values()].sort(
    (a, b) =>
      (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9) || a.tier.localeCompare(b.tier)
  );
  const p95 = alertPercentile(deliverySeconds, 0.95);

  return {
    windowDays,
    byTier: sorted,
    deliverySamples: deliverySeconds.length,
    deliveryP95Seconds: p95 === null ? null : round2(p95),
  };
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function isoOrNull(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export interface RadarOutboxRecentRow {
  id: number;
  alertKey: string;
  channel: string;
  targetKey: string;
  tier: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string | null;
  sentAt: string | null;
}

export interface RadarDailyUsageRow {
  targetKey: string;
  cappedSent: number;
  urgentSent: number;
  /** Tin cụm đã gửi hôm nay (tính vào cap cụm riêng, không vào cap chung). */
  clusterSent: number;
}

export interface RadarClusterSuppressionReason {
  reason: string;
  count: number;
}

export interface RadarClusterAlertsByDay {
  day: string;
  count: number;
}

export interface RadarClusterPriceFallback {
  /** Số outcome đủ member đã đo trong cửa sổ. */
  outcomes: number;
  /** Tổng slot member trên các outcome đó. */
  members: number;
  /** Số slot phải dùng giá đóng cửa gần nhất thay vì giá snapshot. */
  fallbackMembers: number;
  /** fallbackMembers / members (%), null khi chưa có slot nào. */
  fallbackRatePct: number | null;
}

/** Dòng outbox gần nhất (mới → cũ) để Admin thấy alert bị chặn/lỗi và lý do. */
export async function readRecentRadarOutbox(limit = 50): Promise<RadarOutboxRecentRow[]> {
  const take = Math.min(200, Math.max(1, Math.floor(limit)));
  const result = await db.execute(sql`
    SELECT id, alert_key, channel, target_key, tier, status, attempts,
           last_error, created_at, sent_at
    FROM radar_alert_outbox
    ORDER BY created_at DESC, id DESC
    LIMIT ${take}
  `);
  return rowsOf(result).map((row) => ({
    id: Number(row.id),
    alertKey: String(row.alert_key ?? ""),
    channel: String(row.channel ?? ""),
    targetKey: String(row.target_key ?? ""),
    tier: typeof row.tier === "string" ? row.tier : null,
    status: String(row.status ?? ""),
    attempts: Number(row.attempts ?? 0),
    lastError: typeof row.last_error === "string" ? row.last_error : null,
    createdAt: isoOrNull(row.created_at),
    sentAt: isoOrNull(row.sent_at),
  }));
}

/** Mức dùng cap hôm nay theo kênh đích (SENT; URGENT và cụm tách riêng khỏi cap chung). */
export async function readRadarAlertDailyUsage(): Promise<RadarDailyUsageRow[]> {
  const result = await db.execute(sql`
    SELECT target_key,
           count(*) FILTER (
             WHERE (tier IS NULL OR tier <> 'URGENT')
               AND NOT (split_part(alert_key, '|', 1) IN ('gainer', 'loser', 'unusual')
                 OR alert_key LIKE 'cluster-digest|%')
           )::int AS capped_sent,
           count(*) FILTER (WHERE tier = 'URGENT')::int AS urgent_sent,
           count(*) FILTER (
             WHERE (tier IS NULL OR tier <> 'URGENT')
               AND (split_part(alert_key, '|', 1) IN ('gainer', 'loser', 'unusual')
                 OR alert_key LIKE 'cluster-digest|%')
           )::int AS cluster_sent
    FROM radar_alert_outbox
    WHERE status = 'SENT'
      AND sent_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
    GROUP BY target_key
    ORDER BY target_key
  `);
  return rowsOf(result).map((row) => ({
    targetKey: String(row.target_key ?? ""),
    cappedSent: Number(row.capped_sent ?? 0),
    urgentSent: Number(row.urgent_sent ?? 0),
    clusterSent: Number(row.cluster_sent ?? 0),
  }));
}

/** Đọc cửa sổ `windowDays` ngày gần nhất từ outbox (join bias log). */
export async function readRadarAlertStats(windowDays = 7): Promise<RadarAlertStats> {
  const days = Math.min(90, Math.max(1, Math.floor(windowDays)));
  const result = await db.execute(sql`
    SELECT o.tier, o.status, o.sent_at,
           COALESCE(l.logged_at, o.created_at) AS detected_at
    FROM radar_alert_outbox o
    LEFT JOIN radar_bias_log l ON l.id = o.bias_log_id
    WHERE o.created_at >= now() - ${days} * interval '1 day'
  `);

  const rows = rowsOf(result).map<RadarAlertStatRow>((row) => ({
    tier: typeof row.tier === "string" ? row.tier : null,
    status: String(row.status ?? ""),
    sentAt: isoOrNull(row.sent_at),
    detectedAt: isoOrNull(row.detected_at),
  }));
  return summarizeRadarAlertStats(rows, days);
}

/** Lý do chặn tin cụm trong cửa sổ gần nhất (7 ngày). */
export async function readRadarClusterSuppressionReasons(
  windowDays = 7
): Promise<RadarClusterSuppressionReason[]> {
  const days = Math.min(90, Math.max(1, Math.floor(windowDays)));
  const result = await db.execute(sql`
    SELECT coalesce(nullif(last_error, ''), 'không rõ') AS reason,
           count(*)::int AS count
    FROM radar_alert_outbox
    WHERE status = 'SUPPRESSED'
      AND created_at >= now() - ${days} * interval '1 day'
      AND (split_part(alert_key, '|', 1) IN ('gainer', 'loser', 'unusual')
           OR alert_key LIKE 'cluster-digest|%')
    GROUP BY 1
    ORDER BY count DESC, reason ASC
    LIMIT 10
  `);
  return rowsOf(result).map((row) => ({
    reason: String(row.reason ?? "không rõ"),
    count: Number(row.count ?? 0),
  }));
}

/** Số tin cụm đã gửi theo ngày (UTC+7) trong cửa sổ gần nhất. */
export async function readRadarClusterAlertsByDay(
  windowDays = 7
): Promise<RadarClusterAlertsByDay[]> {
  const days = Math.min(90, Math.max(1, Math.floor(windowDays)));
  const result = await db.execute(sql`
    SELECT (sent_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day,
           count(*)::int AS count
    FROM radar_alert_outbox
    WHERE status = 'SENT'
      AND sent_at IS NOT NULL
      AND created_at >= now() - ${days} * interval '1 day'
      AND (split_part(alert_key, '|', 1) IN ('gainer', 'loser', 'unusual')
           OR alert_key LIKE 'cluster-digest|%')
    GROUP BY 1
    ORDER BY 1 ASC
  `);
  return rowsOf(result).map((row) => ({
    day: String(row.day ?? ""),
    count: Number(row.count ?? 0),
  }));
}

/**
 * Tỷ lệ member phải fallback sang giá đóng cửa gần nhất khi tính outcome cụm —
 * đo chất lượng giá snapshot lúc alert. Lỗi bảng chưa migrate → ném để route bắt.
 */
export async function readRadarClusterPriceFallback(
  windowDays = 30
): Promise<RadarClusterPriceFallback> {
  const days = Math.min(365, Math.max(1, Math.floor(windowDays)));
  const result = await db.execute(sql`
    SELECT count(*)::int AS outcomes,
           COALESCE(sum(c.member_count), 0)::int AS members,
           COALESCE(sum(c.fallback_members), 0)::int AS fallback_members
    FROM radar_cluster_alert_outcome c
    JOIN radar_cluster_alert_log l ON l.id = c.log_id
    WHERE c.win IS NOT NULL
      AND c.member_count > 0
      AND c.measured_members = c.member_count
      AND l.logged_at >= now() - ${days} * interval '1 day'
  `);
  const row = rowsOf(result)[0] ?? {};
  const outcomes = Number(row.outcomes ?? 0);
  const members = Number(row.members ?? 0);
  const fallbackMembers = Number(row.fallback_members ?? 0);
  return {
    outcomes,
    members,
    fallbackMembers,
    fallbackRatePct: members > 0 ? round2((fallbackMembers / members) * 100) : null,
  };
}
