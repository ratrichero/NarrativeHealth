// MARKET-CAP-02 — chọn market cap mới nhất hợp lệ cho P3.
//
// Bug cũ: `prepareHistoricalConstituents()` đọc coin_metrics với `ORDER BY date DESC
// LIMIT coinIds*2` mà không lọc source/cột market_cap. Từ khi P6 ghi market cap
// vào dòng `binance_futures` còn dòng `coingecko` để trống, cùng một ngày có 2
// dòng: dòng `coingecko` (market_cap NULL) và dòng `binance_futures` (có giá trị).
// Thứ tự tie không xác định → số coin "eligible" đổi giữa các lượt, có lượt chỉ
// còn <3 → P3-07 Leadership INSUFFICIENT_HISTORY, P3-09 Rotation MISSING.
//
// Quy tắc mới (xác định, không dùng cap cũ):
//   1. Lấy ngày muộn nhất <= endDate mà coin có dòng coin_metrics (bất kỳ source).
//   2. Trên đúng ngày đó, lấy market_cap dương lớn nhất giữa các source.
//   3. Ngày mới nhất chỉ có NULL/0 → coin không có market cap (không rơi về ngày cũ).

import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface LatestMarketCap {
  coinId: number;
  marketCap: number;
  date: string;
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

/** Gộp row SQL thành map coinId → market cap hợp lệ (thuần, test được). */
export function summarizeLatestMarketCaps(
  rows: Array<Record<string, unknown>>
): Map<number, LatestMarketCap> {
  const out = new Map<number, LatestMarketCap>();
  for (const row of rows) {
    const coinId = Number(row.coin_id ?? row.coinId);
    const value = Number(row.market_cap ?? row.marketCap);
    const date = String(row.date ?? "");
    if (!Number.isFinite(coinId) || !Number.isFinite(value) || value <= 0 || !date) continue;
    const current = out.get(coinId);
    if (!current || date > current.date || (date === current.date && value > current.marketCap)) {
      out.set(coinId, { coinId, marketCap: value, date });
    }
  }
  return out;
}

/**
 * Market cap mới nhất hợp lệ tại/before `endDate` cho từng coin.
 * Coin không có market cap dương ở ngày mới nhất sẽ không có trong map.
 */
export async function loadLatestMarketCaps(
  coinIds: readonly number[],
  endDate: string
): Promise<Map<number, LatestMarketCap>> {
  const ids = [...new Set(coinIds.filter((id) => Number.isFinite(id)))];
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    WITH latest AS (
      SELECT coin_id, max(date) AS date
      FROM coin_metrics
      WHERE coin_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
        AND date <= ${endDate}::date
      GROUP BY coin_id
    )
    SELECT l.coin_id,
           l.date::text AS date,
           max(cm.market_cap)::float8 AS market_cap
    FROM latest l
    JOIN coin_metrics cm
      ON cm.coin_id = l.coin_id
     AND cm.date = l.date
     AND cm.market_cap IS NOT NULL
     AND cm.market_cap > 0
    GROUP BY l.coin_id, l.date
  `);
  return summarizeLatestMarketCaps(rowsOf(result));
}
