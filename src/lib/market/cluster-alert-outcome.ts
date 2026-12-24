// RADAR-CLUSTER-OUTCOME: outcome thật cho alert cụm.
//
// Mỗi sự kiện cụm đã đưa vào outbox được ghi một dòng `radar_cluster_alert_log`
// (kèm giá member lúc alert nếu có). Job outcome tính return equal-weight của
// các member tại 1h/4h/24h/3d/7d, relative với BTC, và win theo hướng cụm.
// Precision alert cụm chỉ dùng outcome đủ member (measured = member_count).

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { radarClusterAlertLog, radarClusterAlertOutcome } from "@/db/schema";
import { fetchBinanceFuturesKlines, type KlineData } from "@/lib/collectors/binance";
import type { ClusterEvent } from "@/lib/market/cluster-history";
import {
  HORIZONS,
  horizonHours,
  type ClusterAlertHistoryCell,
  type HorizonId,
} from "@/lib/market/ledger";

const MAX_LOG_ROWS_PER_RUN = 200;
/** Giữ log/outcome cụm bao nhiêu ngày trước khi dọn — đủ cho horizon 7d + đối chiếu tháng. */
export const CLUSTER_ALERT_RETENTION_DAYS = 90;
/** Số log tối đa xoá mỗi lượt job để không giữ transaction quá lâu. */
export const MAX_CLUSTER_PRUNE_ROWS_PER_RUN = 2000;

export interface ClusterAlertLogRow {
  eventKey: string;
  loggedAt: Date;
  side: string;
  clusterId: string;
  label: string;
  eventType: string;
  tier: string | null;
  direction: "up" | "down";
  avgChangePct: number;
  leader: string | null;
  members: string[];
  entryPrices: Record<string, number>;
  btcPrice: number | null;
  channels: string[];
}

export interface ClusterAlertLogInput {
  event: ClusterEvent;
  tier?: string | null;
  channels: string[];
  prices?: Record<string, number> | null;
  btcPrice?: number | null;
  loggedAt?: Date;
}

/** Khoá duy nhất của một lần alert cụm (một sự kiện ở một mốc thời gian). */
export function clusterAlertEventKey(event: ClusterEvent): string {
  return `${event.side}|${event.clusterId}|${event.type}|${event.at}`.slice(0, 240);
}

export function normalizeClusterPrices(
  prices?: Record<string, number> | null
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!prices) return out;
  for (const [symbol, raw] of Object.entries(prices)) {
    const value = Number(raw);
    if (!symbol || !Number.isFinite(value) || value <= 0) continue;
    out[symbol.toUpperCase()] = value;
  }
  return out;
}

/** Dựng row log thuần (test được, không DB). */
export function buildClusterAlertLogRow(input: ClusterAlertLogInput): ClusterAlertLogRow {
  const { event } = input;
  const loggedAt = input.loggedAt ?? new Date(event.at);
  const btc = input.btcPrice === null || input.btcPrice === undefined ? null : Number(input.btcPrice);
  return {
    eventKey: clusterAlertEventKey(event),
    loggedAt: Number.isFinite(loggedAt.getTime()) ? loggedAt : new Date(),
    side: event.side,
    clusterId: event.clusterId,
    label: event.label.slice(0, 200),
    eventType: event.type,
    tier: input.tier ?? null,
    direction: event.direction === "down" ? "down" : "up",
    avgChangePct: Number.isFinite(event.avgChangePct) ? event.avgChangePct : 0,
    leader: event.leader ? event.leader.toUpperCase() : null,
    members: [...new Set(event.members.map((member) => member.toUpperCase()))],
    entryPrices: normalizeClusterPrices(input.prices),
    btcPrice: btc !== null && Number.isFinite(btc) && btc > 0 ? btc : null,
    channels: [...new Set(input.channels.map((channel) => channel.trim()).filter(Boolean))],
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Return trung bình equal-weight của các member (%). Rỗng → null. */
export function basketAvgReturnPct(returns: number[]): number | null {
  const valid = returns.filter((value) => Number.isFinite(value));
  if (valid.length === 0) return null;
  const sum = valid.reduce((total, value) => total + value, 0);
  return round2(sum / valid.length);
}

/** Win theo hướng cụm: up thắng khi return > 0, down thắng khi return < 0. */
export function clusterOutcomeWin(
  direction: "up" | "down",
  avgReturnPct: number | null
): boolean | null {
  if (avgReturnPct === null || !Number.isFinite(avgReturnPct) || avgReturnPct === 0) {
    return null;
  }
  return direction === "down" ? avgReturnPct < 0 : avgReturnPct > 0;
}

/** Close của nến cuối cùng mở trước/đúng mốc thời gian. */
export function closePriceAt(candles: KlineData[], timestamp: number): number | null {
  let found: number | null = null;
  for (const candle of candles) {
    if (candle.openTime <= timestamp) found = Number(candle.close);
    else break;
  }
  return found !== null && Number.isFinite(found) && found > 0 ? found : null;
}

/** Return (%) của một member từ entry tới close cuối trong cửa sổ horizon. */
export function evaluateClusterMemberReturn(
  candles: KlineData[],
  entryPrice: number | null,
  startMs: number,
  endMs: number
): number | null {
  if (entryPrice === null || !Number.isFinite(entryPrice) || entryPrice <= 0) return null;
  const window = candles.filter(
    (candle) => candle.openTime >= startMs && candle.openTime < endMs
  );
  if (window.length === 0) return null;
  const lastClose = Number(window[window.length - 1].close);
  if (!Number.isFinite(lastClose) || lastClose <= 0) return null;
  return ((lastClose - entryPrice) / entryPrice) * 100;
}

/** Ghi log alert cụm; lỗi DB không được làm hỏng luồng gửi alert. */
export async function recordClusterAlertLogs(rows: ClusterAlertLogRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  if (process.env.RADAR_DEMO === "1") return 0;
  try {
    const unique = new Map<string, ClusterAlertLogRow>();
    for (const row of rows) {
      if (!unique.has(row.eventKey)) unique.set(row.eventKey, row);
    }
    const inserted = await db
      .insert(radarClusterAlertLog)
      .values([...unique.values()])
      .onConflictDoNothing()
      .returning({ id: radarClusterAlertLog.id });
    return inserted.length;
  } catch (error) {
    console.warn(
      "[RADAR-CLUSTER-OUTCOME] Không ghi được cluster alert log:",
      error instanceof Error ? error.message : String(error)
    );
    return 0;
  }
}

function returnedRows(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? rows : [];
}

function timeOf(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return Date.parse(String(value));
}

function parseMembers(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).toUpperCase()).filter(Boolean);
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed.map((item) => String(item).toUpperCase()).filter(Boolean)
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parsePrices(value: unknown): Record<string, number> {
  if (typeof value === "string") {
    try {
      return normalizeClusterPrices(JSON.parse(value) as Record<string, number>);
    } catch {
      return {};
    }
  }
  if (value && typeof value === "object") {
    return normalizeClusterPrices(value as Record<string, number>);
  }
  return {};
}

interface DueClusterLogRow {
  id: number;
  logged_at: unknown;
  direction: string;
  members: unknown;
  entry_prices: unknown;
  btc_price: number | null;
  horizons: string[] | null;
}

export interface ClusterOutcomeResult {
  candidates: number;
  symbols: number;
  computed: number;
  inserted: number;
  at: string;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Tính outcome cho các log alert cụm đã đủ tuổi horizon. Mỗi log chỉ fetch
 * klines khi còn horizon tới hạn chưa có outcome; insert idempotent theo
 * (log_id, horizon).
 */
export async function recordClusterAlertOutcomes(now = Date.now()): Promise<ClusterOutcomeResult> {
  const empty: ClusterOutcomeResult = {
    candidates: 0,
    symbols: 0,
    computed: 0,
    inserted: 0,
    at: new Date(now).toISOString(),
  };
  if (process.env.RADAR_DEMO === "1") return empty;

  const result = await db.execute(sql`
    SELECT l.id, l.logged_at, l.direction, l.members, l.entry_prices, l.btc_price,
           COALESCE(o.horizons, '{}') AS horizons
    FROM radar_cluster_alert_log l
    LEFT JOIN LATERAL (
      SELECT array_agg(horizon) AS horizons
      FROM radar_cluster_alert_outcome
      WHERE log_id = l.id
    ) o ON true
    WHERE l.logged_at <= now() - interval '1 hour'
      AND cardinality(COALESCE(o.horizons, '{}')) < CASE
            WHEN l.logged_at <= now() - interval '7 days' THEN 5
            WHEN l.logged_at <= now() - interval '3 days' THEN 4
            WHEN l.logged_at <= now() - interval '24 hours' THEN 3
            WHEN l.logged_at <= now() - interval '4 hours' THEN 2
            ELSE 1
          END
    ORDER BY l.logged_at ASC
    LIMIT ${MAX_LOG_ROWS_PER_RUN}
  `);

  const candidates: Array<{ row: DueClusterLogRow; loggedAtMs: number; missing: HorizonId[] }> = [];
  for (const raw of returnedRows(result) as DueClusterLogRow[]) {
    if (!raw?.id) continue;
    const loggedAtMs = timeOf(raw.logged_at);
    if (!Number.isFinite(loggedAtMs)) continue;
    const have = new Set(Array.isArray(raw.horizons) ? raw.horizons : []);
    const due = HORIZONS.filter(
      (horizon) => now - loggedAtMs >= horizon.hours * 3_600_000
    ).map((horizon) => horizon.id);
    const missing = due.filter((horizon) => !have.has(horizon));
    if (missing.length === 0) continue;
    candidates.push({ row: raw, loggedAtMs, missing });
  }
  if (candidates.length === 0) return empty;

  const startBySymbol = new Map<string, number>();
  for (const { row, loggedAtMs } of candidates) {
    for (const symbol of parseMembers(row.members)) {
      const current = startBySymbol.get(symbol);
      startBySymbol.set(
        symbol,
        current === undefined ? loggedAtMs : Math.min(current, loggedAtMs)
      );
    }
  }
  if (startBySymbol.size === 0) return empty;

  const globalStart = Math.min(...startBySymbol.values());
  const btcCandles = await fetchBinanceFuturesKlines("BTCUSDT", 500, "1h", globalStart).catch(
    () => []
  );
  const symbols = [...startBySymbol.keys()];
  const entries = await mapLimit(symbols, 6, async (symbol) => {
    const candles = await fetchBinanceFuturesKlines(
      `${symbol}USDT`,
      200,
      "1h",
      startBySymbol.get(symbol)
    ).catch(() => []);
    return [symbol, candles] as const;
  });
  const candlesBySymbol = new Map(entries);

  const outcomes = [];
  const computedAt = new Date(now);
  for (const { row, loggedAtMs, missing } of candidates) {
    const members = parseMembers(row.members);
    const entryPrices = parsePrices(row.entry_prices);
    const direction = row.direction === "down" ? "down" : "up";
    const btcPrice = row.btc_price === null ? null : Number(row.btc_price);
    for (const horizon of missing) {
      const endMs = loggedAtMs + horizonHours(horizon) * 3_600_000;
      const returns: number[] = [];
      let fallbackMembers = 0;
      for (const symbol of members) {
        const candles = candlesBySymbol.get(symbol) ?? [];
        const hasSnapshotPrice = entryPrices[symbol] !== undefined;
        const entry = hasSnapshotPrice ? entryPrices[symbol] : closePriceAt(candles, loggedAtMs);
        const value = evaluateClusterMemberReturn(candles, entry, loggedAtMs, endMs);
        if (value === null) continue;
        returns.push(value);
        if (!hasSnapshotPrice) fallbackMembers += 1;
      }
      if (returns.length === 0) continue;
      const avgReturnPct = basketAvgReturnPct(returns);
      const btcStart =
        btcPrice !== null && Number.isFinite(btcPrice) && btcPrice > 0
          ? btcPrice
          : closePriceAt(btcCandles, loggedAtMs);
      const btcEnd = closePriceAt(btcCandles, endMs - 1);
      const btcReturn =
        btcStart !== null && btcEnd !== null && btcStart > 0
          ? ((btcEnd - btcStart) / btcStart) * 100
          : null;
      outcomes.push({
        logId: Number(row.id),
        horizon,
        computedAt,
        avgReturnPct,
        avgRelativePct:
          avgReturnPct !== null && btcReturn !== null ? round2(avgReturnPct - btcReturn) : null,
        measuredMembers: returns.length,
        memberCount: members.length,
        fallbackMembers,
        win: clusterOutcomeWin(direction, avgReturnPct),
      });
    }
  }

  if (outcomes.length === 0) {
    return { ...empty, candidates: candidates.length, symbols: symbols.length };
  }

  const inserted = await db
    .insert(radarClusterAlertOutcome)
    .values(outcomes)
    .onConflictDoNothing()
    .returning({ id: radarClusterAlertOutcome.id });

  return {
    candidates: candidates.length,
    symbols: symbols.length,
    computed: outcomes.length,
    inserted: inserted.length,
    at: new Date(now).toISOString(),
  };
}

/**
 * Dọn log alert cụm quá hạn (outcome xoá theo FK cascade). Chỉ xoá tối đa
 * MAX_CLUSTER_PRUNE_ROWS_PER_RUN dòng mỗi lượt để job luôn ngắn.
 */
export async function pruneClusterAlertData(now = Date.now()): Promise<number> {
  if (process.env.RADAR_DEMO === "1") return 0;
  const cutoff = new Date(now - CLUSTER_ALERT_RETENTION_DAYS * 86_400_000);
  const result = await db.execute(sql`
    WITH doomed AS (
      SELECT id
      FROM radar_cluster_alert_log
      WHERE logged_at < ${cutoff}::timestamptz
      ORDER BY logged_at ASC
      LIMIT ${MAX_CLUSTER_PRUNE_ROWS_PER_RUN}
    )
    DELETE FROM radar_cluster_alert_log l
    USING doomed d
    WHERE l.id = d.id
    RETURNING l.id
  `);
  return returnedRows(result).length;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2OrNull(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

export interface ClusterAlertHistoryRawRow {
  direction: string;
  horizon: string;
  n: number;
  wins: number;
  avgEdgePct: number | null;
  avgRelativeEdgePct: number | null;
}

const HISTORY_DIRECTION_ORDER: Record<string, number> = { up: 0, down: 1 };
const HISTORY_HORIZON_ORDER: Record<string, number> = Object.fromEntries(
  HORIZONS.map((horizon, index) => [horizon.id, index])
);

/** Gộp raw row thành bảng win rate theo hướng × horizon (thuần, test được). */
export function summarizeClusterAlertHistory(
  rows: ClusterAlertHistoryRawRow[]
): ClusterAlertHistoryCell[] {
  const cells: ClusterAlertHistoryCell[] = [];
  for (const row of rows) {
    if (!row || typeof row.horizon !== "string") continue;
    const n = Number(row.n);
    if (!Number.isFinite(n) || n <= 0) continue;
    const direction: "up" | "down" = row.direction === "down" ? "down" : "up";
    const wins = Math.min(n, Math.max(0, Number(row.wins) || 0));
    cells.push({
      direction,
      horizon: row.horizon,
      n,
      wins,
      hitRate: round1((wins / n) * 100),
      avgEdgePct: round2OrNull(
        row.avgEdgePct === null || row.avgEdgePct === undefined ? null : Number(row.avgEdgePct)
      ),
      avgRelativeEdgePct: round2OrNull(
        row.avgRelativeEdgePct === null || row.avgRelativeEdgePct === undefined
          ? null
          : Number(row.avgRelativeEdgePct)
      ),
    });
  }
  cells.sort(
    (a, b) =>
      (HISTORY_DIRECTION_ORDER[a.direction] ?? 9) -
        (HISTORY_DIRECTION_ORDER[b.direction] ?? 9) ||
      (HISTORY_HORIZON_ORDER[a.horizon] ?? 99) - (HISTORY_HORIZON_ORDER[b.horizon] ?? 99) ||
      a.direction.localeCompare(b.direction) ||
      a.horizon.localeCompare(b.horizon)
  );
  return cells;
}

/**
 * Lịch sử win rate của alert cụm thật theo hướng × horizon, chỉ tính outcome
 * đủ member (giống quy tắc precision cụm). Lỗi bảng chưa migrate → mảng rỗng.
 */
export async function readClusterAlertHistory(
  windowDays = 30
): Promise<ClusterAlertHistoryCell[]> {
  const days = Math.min(365, Math.max(1, Math.floor(windowDays)));
  try {
    const result = await db.execute(sql`
      SELECT l.direction,
             c.horizon,
             count(*)::int AS n,
             sum(CASE WHEN c.win THEN 1 ELSE 0 END)::int AS wins,
             avg(CASE WHEN l.direction = 'down' THEN -c.avg_return_pct
                      ELSE c.avg_return_pct END)::float8 AS avg_edge_pct,
             avg(CASE WHEN l.direction = 'down' THEN -c.avg_relative_pct
                      ELSE c.avg_relative_pct END)::float8 AS avg_relative_edge_pct
      FROM radar_cluster_alert_log l
      JOIN radar_cluster_alert_outcome c ON c.log_id = l.id
      WHERE c.win IS NOT NULL
        AND c.member_count > 0
        AND c.measured_members = c.member_count
        AND l.logged_at >= now() - ${days} * interval '1 day'
      GROUP BY 1, 2
    `);
    return summarizeClusterAlertHistory(
      returnedRows(result).map<ClusterAlertHistoryRawRow>((row) => {
        const record = row as Record<string, unknown>;
        return {
          direction: String(record.direction ?? "up"),
          horizon: String(record.horizon ?? ""),
          n: Number(record.n ?? 0),
          wins: Number(record.wins ?? 0),
          avgEdgePct:
            record.avg_edge_pct === null || record.avg_edge_pct === undefined
              ? null
              : Number(record.avg_edge_pct),
          avgRelativeEdgePct:
            record.avg_relative_edge_pct === null || record.avg_relative_edge_pct === undefined
              ? null
              : Number(record.avg_relative_edge_pct),
        };
      })
    );
  } catch (error) {
    console.warn(
      "[RADAR-CLUSTER-OUTCOME] không đọc được lịch sử alert cụm:",
      error instanceof Error ? error.message : String(error)
    );
    return [];
  }
}
