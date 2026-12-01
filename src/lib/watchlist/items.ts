import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  coins,
  healthScores,
  marketPriceDaily,
  recommendations,
  topRecommendationPicks,
  watchlists,
} from "@/db/schema";
import { getBusinessDate, getHealthStatus } from "@/lib/utils";
import { directionPnlPct } from "@/lib/dashboard/get-dashboard-data";
import type { WatchlistItem } from "@/types";

/**
 * Watchlist + health/recommendation + open pick của từng coin.
 *
 * Batch 5 query thay vì 2 query mỗi item; dùng chung cho API admin và trang
 * share read-only để hai nơi không lệch logic enrich.
 */
export async function getWatchlistItems(): Promise<WatchlistItem[]> {
  const today = getBusinessDate();

  const items = await db
    .select({
      id: watchlists.id,
      coinId: watchlists.coinId,
      note: watchlists.note,
      priority: watchlists.priority,
      symbol: coins.symbol,
      name: coins.name,
    })
    .from(watchlists)
    .innerJoin(coins, eq(coins.id, watchlists.coinId))
    .orderBy(desc(watchlists.priority), watchlists.createdAt);

  if (items.length === 0) return [];

  const coinIds = items.map((item) => item.coinId);
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 86400_000)
    .toISOString()
    .slice(0, 10);

  const [healthRows, recommendationRows, pickRows, priceRows] = await Promise.all([
    db
      .select({
        coinId: healthScores.coinId,
        healthScore: healthScores.healthScore,
        scoreChange: healthScores.scoreChange,
        confidenceScore: healthScores.confidenceScore,
      })
      .from(healthScores)
      .where(and(eq(healthScores.date, today), inArray(healthScores.coinId, coinIds))),
    db
      .select({ coinId: recommendations.coinId, signal: recommendations.signal })
      .from(recommendations)
      .where(and(eq(recommendations.date, today), inArray(recommendations.coinId, coinIds))),
    db
      .select({
        coinId: topRecommendationPicks.coinId,
        direction: topRecommendationPicks.direction,
        dataDate: topRecommendationPicks.dataDate,
        entryMid: topRecommendationPicks.entryMid,
      })
      .from(topRecommendationPicks)
      .where(
        and(
          inArray(topRecommendationPicks.coinId, coinIds),
          eq(topRecommendationPicks.hasSetup, true),
          eq(topRecommendationPicks.pickKind, "GENUINE"),
          eq(topRecommendationPicks.backtestStatus, "PENDING"),
          gte(topRecommendationPicks.dataDate, cutoff)
        )
      )
      .orderBy(desc(topRecommendationPicks.dataDate), topRecommendationPicks.slot),
    db
      .selectDistinctOn([marketPriceDaily.coinId], {
        coinId: marketPriceDaily.coinId,
        close: marketPriceDaily.close,
      })
      .from(marketPriceDaily)
      .where(inArray(marketPriceDaily.coinId, coinIds))
      .orderBy(marketPriceDaily.coinId, desc(marketPriceDaily.date)),
  ]);

  const healthByCoin = new Map(healthRows.map((row) => [row.coinId, row]));
  const signalByCoin = new Map(recommendationRows.map((row) => [row.coinId, row.signal]));
  const closeByCoin = new Map(priceRows.map((row) => [row.coinId, Number(row.close)]));
  const pickByCoin = new Map<number, (typeof pickRows)[number]>();
  for (const pick of pickRows) {
    if (!pickByCoin.has(pick.coinId)) pickByCoin.set(pick.coinId, pick);
  }

  return items.map((item) => {
    const health = healthByCoin.get(item.coinId);
    const pick = pickByCoin.get(item.coinId);
    const entry = pick?.entryMid != null ? Number(pick.entryMid) : null;
    const price = closeByCoin.get(item.coinId) ?? null;

    return {
      ...item,
      priority: item.priority ?? 0,
      healthScore: health?.healthScore ?? null,
      scoreChange: health?.scoreChange ?? null,
      status: health ? getHealthStatus(health.healthScore) : null,
      signal: (signalByCoin.get(item.coinId) ?? null) as WatchlistItem["signal"],
      confidenceScore: health?.confidenceScore ?? null,
      pendingPick: pick
        ? {
            direction: pick.direction,
            dataDate: pick.dataDate,
            pnlPct: directionPnlPct(pick.direction, entry, price),
            daysOpen: Math.max(
              0,
              Math.round((Date.parse(today) - Date.parse(pick.dataDate)) / 86400_000)
            ),
          }
        : null,
    };
  });
}
