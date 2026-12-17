/**
 * P3-GAP-BACKFILL — điền lại các bảng dẫn xuất bị thiếu trong khoảng scheduler
 * sập 2026-11-28..2026-12-14: coin_metrics (OI/funding/marketCap), features,
 * health_scores, narrative_health.
 *
 * Dữ liệu gốc dùng để tính:
 *   • market_price_daily (klines Binance đã có đủ các ngày trong gap)
 *   • Binance Futures OI history (`/futures/data/openInterestHist`, 30 ngày gần)
 *   • Binance Futures funding history (`/fapi/v1/fundingRate`)
 *   • market cap = supply proxy (từ coin_metrics gần nhất trước gap) × close ngày đó
 *
 * Công thức dùng đúng `runFeatureEngine` / `calculateHealthScore` /
 * `calculateWeightedNarrativeHealth` của pipeline hiện tại. Ghi bằng upsert
 * theo unique key nên chạy lại an toàn. KHÔNG tự xóa dữ liệu.
 *
 * Usage:
 *   npx tsx scripts/backfill-p3-gap.ts --from=2026-11-28 --to=2026-12-14 [--dry-run]
 */

import { and, asc, desc, eq, lte } from "drizzle-orm";
import { db } from "../src/db";
import {
  coinMetrics,
  coinNarratives,
  coins,
  featureVersions,
  features,
  healthScores,
  marketPriceDaily,
  narrativeHealth,
  narratives,
  p6FeatureVersions,
  ruleVersions,
  scoreConfigs,
} from "../src/db/schema";
import { fetchBinanceOIHistory } from "../src/lib/collectors/binance";
import {
  calculateHealthScore,
  runFeatureEngine,
  type SourceOk,
} from "../src/lib/features/engine";
import {
  calculateWeightedNarrativeHealth,
  type CoinHealthData,
} from "../src/lib/scoring/narrative-health";
import { getBusinessDate, getHealthStatus } from "../src/lib/utils";

const BINANCE_FUTURES_API = "https://fapi.binance.com/fapi/v1";
const CONCURRENCY = 6;

interface PriceRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function argValue(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function dateLabels(from: string, to: string): string[] {
  const out: string[] = [];
  const cur = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cur <= end) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

async function pMapLimit<T, R>(items: T[], worker: (item: T) => Promise<R>, limit: number): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

async function fetchFundingHistory(
  symbol: string,
  startTime: number,
  endTime: number
): Promise<{ date: string; rate: number }[]> {
  try {
    const url =
      `${BINANCE_FUTURES_API}/fundingRate?symbol=${encodeURIComponent(symbol)}` +
      `&startTime=${startTime}&endTime=${endTime}&limit=1000`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      console.warn(`[funding] ${symbol}: HTTP ${res.status}`);
      return [];
    }
    const rows = (await res.json()) as { fundingTime: number; fundingRate: string }[];
    if (!Array.isArray(rows)) return [];
    const byDate = new Map<string, number>();
    for (const row of rows) {
      const rate = parseFloat(row.fundingRate);
      if (!Number.isFinite(rate)) continue;
      byDate.set(getBusinessDate(new Date(row.fundingTime)), rate);
    }
    return Array.from(byDate.entries()).map(([date, rate]) => ({ date, rate }));
  } catch (error) {
    console.warn(`[funding] ${symbol}:`, error instanceof Error ? error.message : error);
    return [];
  }
}

async function main(): Promise<void> {
  const from = argValue("from", "2026-11-28");
  const to = argValue("to", "2026-12-14");
  const dryRun = process.argv.includes("--dry-run");
  const dates = dateLabels(from, to);
  console.log(`[backfill] range=${from}..${to} dates=${dates.length} dryRun=${dryRun}`);

  const activeCoins = await db.select().from(coins).where(eq(coins.isActive, true));
  const activeNarratives = await db.select().from(narratives).where(eq(narratives.isActive, true));
  const [featureVersion] = await db
    .select()
    .from(featureVersions)
    .where(eq(featureVersions.isActive, true))
    .limit(1);
  const [p6Version] = await db
    .select()
    .from(p6FeatureVersions)
    .where(eq(p6FeatureVersions.isActive, true))
    .limit(1);
  const [ruleVersion] = await db
    .select()
    .from(ruleVersions)
    .orderBy(desc(ruleVersions.id))
    .limit(1);
  if (!featureVersion || !ruleVersion) {
    throw new Error("Missing active feature/rule version");
  }

  const configs = await db.select().from(scoreConfigs).where(eq(scoreConfigs.isActive, true));
  const healthWeights = { trend: 0.35, derivative: 0.35, volume: 0.2, momentum: 0.1 };
  const confidenceWeights = { binance_spot: 0.4, binance_futures: 0.4, coingecko: 0.2 };
  for (const config of configs) {
    if (config.configKey === "health_weights" && typeof config.configValue === "object") {
      Object.assign(healthWeights, config.configValue);
    }
    if (config.configKey === "confidence_weights" && typeof config.configValue === "object") {
      Object.assign(confidenceWeights, config.configValue);
    }
  }

  // ── Prices (all history up to `to`) ──
  const priceRows = await db
    .select({
      coinId: marketPriceDaily.coinId,
      date: marketPriceDaily.date,
      open: marketPriceDaily.open,
      high: marketPriceDaily.high,
      low: marketPriceDaily.low,
      close: marketPriceDaily.close,
      volume: marketPriceDaily.volume,
    })
    .from(marketPriceDaily)
    .where(lte(marketPriceDaily.date, to))
    .orderBy(asc(marketPriceDaily.date));

  const pricesByCoin = new Map<number, PriceRow[]>();
  for (const row of priceRows) {
    const list = pricesByCoin.get(row.coinId) ?? [];
    list.push({
      date: row.date,
      open: parseFloat(row.open),
      high: parseFloat(row.high),
      low: parseFloat(row.low),
      close: parseFloat(row.close),
      volume: parseFloat(row.volume),
    });
    pricesByCoin.set(row.coinId, list);
  }
  const closeByCoinDate = new Map<string, number>();
  for (const [coinId, rows] of pricesByCoin) {
    for (const row of rows) closeByCoinDate.set(`${coinId}|${row.date}`, row.close);
  }

  // ── Supply proxy: marketCap/close từ dòng coin_metrics gần nhất trước gap ──
  const mcapBefore = await db
    .select({ coinId: coinMetrics.coinId, date: coinMetrics.date, marketCap: coinMetrics.marketCap })
    .from(coinMetrics)
    .where(and(lte(coinMetrics.date, from)))
    .orderBy(desc(coinMetrics.date));
  const mcapAfter = await db
    .select({ coinId: coinMetrics.coinId, date: coinMetrics.date, marketCap: coinMetrics.marketCap })
    .from(coinMetrics)
    .orderBy(asc(coinMetrics.date));
  const supplyByCoin = new Map<number, number>();
  for (const source of [mcapBefore, mcapAfter]) {
    for (const row of source) {
      if (supplyByCoin.has(row.coinId)) continue;
      if (!row.marketCap) continue;
      const close = closeByCoinDate.get(`${row.coinId}|${row.date}`) ?? closeByCoinDate.get(`${row.coinId}|${to}`);
      if (!close || close <= 0) continue;
      const supply = parseFloat(row.marketCap) / close;
      if (Number.isFinite(supply) && supply > 0) supplyByCoin.set(row.coinId, supply);
    }
  }

  // ── Binance history: OI + funding cho từng coin futures ──
  const startMs = Date.parse(`${from}T00:00:00Z`) - 2 * 86_400_000;
  const endMs = Date.parse(`${to}T23:59:59Z`);
  const futuresCoins = activeCoins.filter((c) => c.binanceFuturesSymbol);
  const histories = await pMapLimit(
    futuresCoins,
    async (coin) => {
      const [oi, funding] = await Promise.all([
        fetchBinanceOIHistory(coin.binanceFuturesSymbol as string, "1d", 30),
        fetchFundingHistory(coin.binanceFuturesSymbol as string, startMs, endMs),
      ]);
      const oiByDate = new Map<string, number>();
      for (const point of oi) {
        oiByDate.set(getBusinessDate(new Date(point.timestamp)), point.openInterest);
      }
      const fundingByDate = new Map<string, number>();
      for (const point of funding) fundingByDate.set(point.date, point.rate);
      return { coinId: coin.id, symbol: coin.symbol, oiByDate, fundingByDate };
    },
    CONCURRENCY
  );
  const oiMap = new Map<number, Map<string, number>>();
  const fundingMap = new Map<number, Map<string, number>>();
  for (const h of histories) {
    oiMap.set(h.coinId, h.oiByDate);
    fundingMap.set(h.coinId, h.fundingByDate);
  }

  // ── Previous scores (trước gap) để nối chuỗi scoreChange ──
  const prevHealthRows = await db
    .select({ coinId: healthScores.coinId, healthScore: healthScores.healthScore })
    .from(healthScores)
    .where(eq(healthScores.date, "2026-11-27"));
  const prevCoinHealth = new Map<number, number>();
  for (const row of prevHealthRows) prevCoinHealth.set(row.coinId, row.healthScore);

  const prevNarrativeRows = await db
    .select({ narrativeId: narrativeHealth.narrativeId, healthScore: narrativeHealth.healthScore })
    .from(narrativeHealth)
    .where(eq(narrativeHealth.date, "2026-11-27"));
  const prevNarrativeScore = new Map<number, number>();
  for (const row of prevNarrativeRows) prevNarrativeScore.set(row.narrativeId, row.healthScore);

  const narrativeCoins = await db
    .select({ narrativeId: coinNarratives.narrativeId, coinId: coinNarratives.coinId })
    .from(coinNarratives);
  const coinsByNarrative = new Map<number, number[]>();
  for (const row of narrativeCoins) {
    const list = coinsByNarrative.get(row.narrativeId) ?? [];
    list.push(row.coinId);
    coinsByNarrative.set(row.narrativeId, list);
  }
  const activeCoinById = new Map(activeCoins.map((c) => [c.id, c]));

  let featuresWritten = 0;
  let healthWritten = 0;
  let narrativeWritten = 0;

  for (const date of dates) {
    const healthByCoin = new Map<number, { healthScore: number; confidenceScore: number; marketCap: number | null }>();

    for (const coin of activeCoins) {
      const allPrices = pricesByCoin.get(coin.id) ?? [];
      const priceData = allPrices.filter((p) => p.date <= date);
      if (priceData.length < 20) continue;

      const closes = allPrices.filter((p) => p.date === date);
      const close = closes.length > 0 ? closes[closes.length - 1].close : null;

      const oiByDate = oiMap.get(coin.id);
      const fundingByDate = fundingMap.get(coin.id);
      let oiCurrent: number | null = oiByDate?.get(date) ?? null;
      let oiPrev: number | null = null;
      if (oiByDate) {
        const earlierDates = Array.from(oiByDate.keys()).filter((d) => d < date).sort();
        const prevDate = earlierDates[earlierDates.length - 1];
        if (prevDate) oiPrev = oiByDate.get(prevDate) ?? null;
      }
      const fundingRate = fundingByDate?.get(date) ?? null;
      // Coin không có futures: giữ null (không bịa số liệu phái sinh).
      if (!coin.binanceFuturesSymbol) {
        oiCurrent = null;
        oiPrev = null;
      }
      const supply = supplyByCoin.get(coin.id);
      const marketCap = supply && close ? supply * close : null;

      const sourceOk: SourceOk = {
        binance_spot: false,
        binance_futures: Boolean(coin.binanceFuturesSymbol && (oiCurrent !== null || fundingRate !== null)),
        coingecko: marketCap !== null,
      };
      const featureResult = runFeatureEngine(
        priceData.map((p) => ({ ...p })),
        { openInterest: oiCurrent, openInterestPrev: oiPrev, fundingRate, marketCap },
        healthWeights,
        confidenceWeights,
        sourceOk,
        date
      );

      if (!dryRun) {
        await db
          .insert(coinMetrics)
          .values({
            coinId: coin.id,
            date,
            openInterest: oiCurrent !== null ? String(oiCurrent) : null,
            fundingRate: fundingRate !== null ? String(fundingRate) : null,
            marketCap: marketCap !== null ? String(marketCap) : null,
            source: "binance_futures",
          })
          .onConflictDoUpdate({
            target: [coinMetrics.coinId, coinMetrics.date, coinMetrics.source],
            set: {
              openInterest: oiCurrent !== null ? String(oiCurrent) : null,
              fundingRate: fundingRate !== null ? String(fundingRate) : null,
              marketCap: marketCap !== null ? String(marketCap) : null,
            },
          });

        await db
          .insert(features)
          .values({
            coinId: coin.id,
            date,
            versionId: featureVersion.id,
            p6VersionId: p6Version?.id ?? null,
            trendScore: featureResult.trend_score,
            derivativeScore: featureResult.derivative_score,
            volumeScore: featureResult.volume_score,
            momentumScore: featureResult.momentum_score,
            trendDetail: featureResult.trend_detail,
            derivativeDetail: featureResult.derivative_detail,
            volumeDetail: featureResult.volume_detail,
            momentumDetail: featureResult.momentum_detail,
            confidenceScore: featureResult.confidence_score,
            dataCompleteness: featureResult.data_completeness,
            missingSources: featureResult.missing_sources,
            sourceProvenance: {
              backfill: {
                reason: "scheduler-outage-2026-11-28..2026-12-14",
                method: "prices + binance OI/funding history + supply proxy",
                marketCapDerived: marketCap !== null,
              },
            } as Record<string, unknown>,
            calculatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [features.coinId, features.date, features.versionId],
            set: {
              p6VersionId: p6Version?.id ?? null,
              trendScore: featureResult.trend_score,
              derivativeScore: featureResult.derivative_score,
              volumeScore: featureResult.volume_score,
              momentumScore: featureResult.momentum_score,
              trendDetail: featureResult.trend_detail,
              derivativeDetail: featureResult.derivative_detail,
              volumeDetail: featureResult.volume_detail,
              momentumDetail: featureResult.momentum_detail,
              confidenceScore: featureResult.confidence_score,
              dataCompleteness: featureResult.data_completeness,
              missingSources: featureResult.missing_sources,
              sourceProvenance: {
                backfill: {
                  reason: "scheduler-outage-2026-11-28..2026-12-14",
                  method: "prices + binance OI/funding history + supply proxy",
                  marketCapDerived: marketCap !== null,
                },
              } as Record<string, unknown>,
              calculatedAt: new Date(),
            },
          });
        featuresWritten += 1;
      }

      const healthScore = calculateHealthScore(
        featureResult.trend_score,
        featureResult.derivative_score,
        featureResult.volume_score,
        featureResult.momentum_score,
        healthWeights
      );
      const prevHealth = prevCoinHealth.get(coin.id);
      const scoreChange = prevHealth !== undefined ? healthScore - prevHealth : null;

      if (!dryRun) {
        await db
          .insert(healthScores)
          .values({
            coinId: coin.id,
            date,
            healthScore,
            previousScore: prevHealth ?? null,
            scoreChange,
            status: getHealthStatus(healthScore),
            confidenceScore: featureResult.confidence_score,
            weightBreakdown: {
              trend: featureResult.trend_score * healthWeights.trend,
              derivative: featureResult.derivative_score * healthWeights.derivative,
              volume: featureResult.volume_score * healthWeights.volume,
              momentum: featureResult.momentum_score * healthWeights.momentum,
            },
            ruleVersionId: ruleVersion.id,
          })
          .onConflictDoUpdate({
            target: [healthScores.coinId, healthScores.date],
            set: {
              healthScore,
              previousScore: prevHealth ?? null,
              scoreChange,
              status: getHealthStatus(healthScore),
              confidenceScore: featureResult.confidence_score,
              weightBreakdown: {
                trend: featureResult.trend_score * healthWeights.trend,
                derivative: featureResult.derivative_score * healthWeights.derivative,
                volume: featureResult.volume_score * healthWeights.volume,
                momentum: featureResult.momentum_score * healthWeights.momentum,
              },
              ruleVersionId: ruleVersion.id,
            },
          });
        healthWritten += 1;
      }
      prevCoinHealth.set(coin.id, healthScore);
      healthByCoin.set(coin.id, {
        healthScore,
        confidenceScore: featureResult.confidence_score,
        marketCap,
      });
    }

    // ── narrative_health cho ngày này ──
    for (const narrative of activeNarratives) {
      const memberIds = (coinsByNarrative.get(narrative.id) ?? []).filter((id) => activeCoinById.has(id));
      const coinScores: CoinHealthData[] = memberIds
        .map((coinId) => {
          const health = healthByCoin.get(coinId);
          if (!health) return null;
          return {
            coinId,
            symbol: activeCoinById.get(coinId)?.symbol ?? `coin_${coinId}`,
            healthScore: health.healthScore,
            confidenceScore: health.confidenceScore,
            marketCap: health.marketCap,
          };
        })
        .filter((x): x is CoinHealthData => x !== null);
      if (coinScores.length === 0) continue;

      const prevScore = prevNarrativeScore.get(narrative.id);
      const result = calculateWeightedNarrativeHealth(
        narrative.id,
        date,
        coinScores,
        ruleVersion.id,
        prevScore
      );

      if (!dryRun) {
        const values = {
          healthScore: result.healthScore,
          previousScore: prevScore ?? null,
          scoreChange: result.scoreChange,
          status: result.status,
          coinCount: coinScores.length,
          topCoinId: result.topCoinId,
          weakestCoinId: result.weakestCoinId,
          avgConfidence: result.avgConfidence,
          coinBreakdown: coinScores.map((c) => ({
            coinId: c.coinId,
            score: c.healthScore,
            weight: result.weightDetails[c.symbol]?.weight ?? 1 / coinScores.length,
          })),
          ruleVersionId: ruleVersion.id,
          weightingMethod: result.weightingMethod,
          weightDetails: result.weightDetails,
        };
        await db
          .insert(narrativeHealth)
          .values({ narrativeId: narrative.id, date, ...values })
          .onConflictDoUpdate({
            target: [narrativeHealth.narrativeId, narrativeHealth.date],
            set: values,
          });
        narrativeWritten += 1;
      }
      prevNarrativeScore.set(narrative.id, result.healthScore);
    }

    console.log(
      `[backfill] ${date}: coins=${healthByCoin.size} narratives=${activeNarratives.length}${dryRun ? " (dry-run)" : ""}`
    );
  }

  console.log(
    `[backfill] DONE dates=${dates.length} features=${featuresWritten} health_scores=${healthWritten} narrative_health=${narrativeWritten}${dryRun ? " (dry-run, no writes)" : ""}`
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("[backfill] FAILED:", error);
    process.exit(1);
  });
