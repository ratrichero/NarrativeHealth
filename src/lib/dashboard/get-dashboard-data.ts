import { unstable_cache } from "next/cache";
import { db } from "@/db";
import {
  narratives,
  coins,
  coinNarratives,
  narrativeHealth,
  healthScores,
  recommendations,
  sourceStatus,
  features,
  marketPriceDaily,
  topRecommendationPicks,
  catalystEvents,
  appSettings,
} from "@/db/schema";
import { eq, desc, asc, and, gte, inArray, sql } from "drizzle-orm";
import { getHealthStatus, getBusinessDate, getYesterdayBusinessDate } from "@/lib/utils";
import { detectClusterEvents } from "@/lib/market/cluster-history";
import type { ClusterEvent, ClusterHistoryEntry } from "@/lib/market/cluster-history";
import type {
  CoinBasic,
  DashboardData,
  DashboardDigestItem,
  NarrativeSummary,
  OpenPick,
} from "@/types";

/**
 * Logic dashboard dùng chung cho API `/api/dashboard` và trang chủ SSR.
 * Trả thẳng payload `data` (không bọc NextResponse) để server component gọi được.
 */
export interface DashboardOptions {
  /** Ngày dữ liệu cụ thể (permalink `/report/[date]`); bỏ trống = ngày mới nhất. */
  date?: string;
}

let cachedLatestDashboard: (() => Promise<DashboardData>) | null = null;

/**
 * Bản có cache cho dashboard "mới nhất". Permalink theo ngày luôn đọc tươi vì
 * dữ liệu quá khứ không đổi. Cache 60s + tag để refresh chủ động invalidation.
 * Baseline đo trên dev DB (30/11/2026): 4.5s lần đầu, 3.2s lần ấm — cache
 * 60s cắt các lần lặp lại giữa các request SSR/API.
 */
export async function getDashboardDataCached(
  options: DashboardOptions = {}
): Promise<DashboardData> {
  if (options.date) return getDashboardData(options);
  if (!cachedLatestDashboard) {
    cachedLatestDashboard = unstable_cache(() => getDashboardData(), ["dashboard:latest"], {
      revalidate: 60,
      tags: ["dashboard"],
    });
  }
  return cachedLatestDashboard();
}

export async function getDashboardData(options: DashboardOptions = {}): Promise<DashboardData> {
  try {
    const today = getBusinessDate();
    const yesterday = getYesterdayBusinessDate();
    const requestedDate = options.date ?? null;

    // Fetch active narratives with their health scores
    const activeNarratives = await db
      .select({
        id: narratives.id,
        name: narratives.name,
        description: narratives.description,
      })
      .from(narratives)
      .where(eq(narratives.isActive, true));

    // SQ-FIX: Always serve the freshest available data, never a blank report.
    // The business date (Asia/Ho_Chi_Minh) rolls over at midnight VN. If the
    // daily refresh has not run yet, there is no row for `today` and the old
    // code rendered placeholder score 50 for every narrative until the user
    // hit Refresh Data manually. Instead: detect the latest date that actually
    // has narrative_health rows and query against that date, so both manual
    // refresh and scheduler refresh show up immediately, first visit included.
    let latestDataDate: string | null = null;
    if (!requestedDate) {
      if (activeNarratives.length === 0) {
        latestDataDate = null;
      } else {
        const [latestHealthRow] = await db
          .select({ date: narrativeHealth.date })
          .from(narrativeHealth)
          .where(
            sql`${narrativeHealth.narrativeId} IN (${sql.join(
              activeNarratives.map((n) => sql`${n.id}`),
              sql`, `
            )})`
          )
          .orderBy(desc(narrativeHealth.date))
          .limit(1);
        latestDataDate = latestHealthRow?.date ?? null;
      }
    }

    // Primary date = requested date, else freshest date with data (falls back
    // from today); secondary = the day before it (for score-change comparison).
    const { dataDate, prevDate, dataIsStale } = resolveDashboardDates({
      today,
      yesterday,
      latestHealthDate: latestDataDate,
      requestedDate,
    });
    // Fetch narrative health data for the resolved data dates
    const narrativeHealthData =
      activeNarratives.length === 0
        ? []
        : await db
            .select()
            .from(narrativeHealth)
            .where(
              and(
                gte(narrativeHealth.date, prevDate),
                sql`${narrativeHealth.narrativeId} IN (${sql.join(
                  activeNarratives.map((n) => sql`${n.id}`),
                  sql`, `
                )})`
              )
            )
            .orderBy(desc(narrativeHealth.date));

    // Get coin counts per narrative
    const coinCountsResult = await db
      .select({
        narrativeId: coinNarratives.narrativeId,
        count: sql<number>`count(*)::int`,
      })
      .from(coinNarratives)
      .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
      .where(eq(coins.isActive, true))
      .groupBy(coinNarratives.narrativeId);

    const coinCountMap = new Map(coinCountsResult.map((c) => [c.narrativeId, c.count]));

    // PA-A/DASH-FIX: nạp coin + health của topCoin/weakestCoin theo `dataDate`
    // bằng 2 query gộp thay vì 2–4 query tuần tự cho mỗi narrative. Trước đây
    // health được query theo `today`, nên khi dashboard hiển thị dữ liệu cũ
    // (dataIsStale) mọi topCoin/weakestCoin đều ra 0 điểm giả.
    const referencedCoinIds = Array.from(
      new Set(
        narrativeHealthData
          .filter((h) => h.date === dataDate)
          .flatMap((h) => [h.topCoinId, h.weakestCoinId])
          .filter((id): id is number => typeof id === "number")
      )
    );
    const referencedCoins = referencedCoinIds.length
      ? await db
          .select({ id: coins.id, symbol: coins.symbol, name: coins.name })
          .from(coins)
          .where(inArray(coins.id, referencedCoinIds))
      : [];
    const referencedHealth = referencedCoinIds.length
      ? await db
          .select({
            coinId: healthScores.coinId,
            date: healthScores.date,
            healthScore: healthScores.healthScore,
          })
          .from(healthScores)
          .where(
            and(
              inArray(healthScores.coinId, referencedCoinIds),
              eq(healthScores.date, dataDate)
            )
          )
      : [];
    const coinForNarrative = buildNarrativeCoinLookup(
      referencedCoins,
      referencedHealth,
      dataDate
    );

    // Build narrative summaries
    const narrativeSummaries = await Promise.all(
      activeNarratives.map(async (narrative) => {
        // SQ-FIX: look up health rows against the resolved data dates, and
        // never fabricate a score. If there is genuinely no data, status is
        // null so the UI shows "No Data" instead of a fake 50/CAUTION badge.
        const healthData = narrativeHealthData.find(
          (h) => h.narrativeId === narrative.id && h.date === dataDate
        );
        const prevHealthData = narrativeHealthData.find(
          (h) => h.narrativeId === narrative.id && h.date === prevDate
        );

        const topCoin = coinForNarrative(healthData?.topCoinId ?? null);
        const weakestCoin = coinForNarrative(healthData?.weakestCoinId ?? null);

        const score = healthData?.healthScore ?? null;

        return {
          id: narrative.id,
          name: narrative.name,
          healthScore: score,
          previousScore: prevHealthData?.healthScore || null,
          scoreChange: healthData?.scoreChange ?? null,
          status: score !== null ? getHealthStatus(score) : null,
          coinCount: coinCountMap.get(narrative.id) || 0,
          topCoin,
          weakestCoin,
          avgConfidence: healthData?.avgConfidence || null,
          signal: null,
        };
      })
    );

    // Sort by health score (nulls last)
    narrativeSummaries.sort(
      (a, b) => (b.healthScore ?? -1) - (a.healthScore ?? -1)
    );

    // PA-A (MOVE-COMPOSITE, revised): "Strongest Coins" / "Weakest Coins"
    // must be explainable from the columns actually displayed. The previous
    // bull/bear composites weighted invisible inputs (trend, momentum, and
    // change×8 for bears), producing orders like TRUTH (51, −12.8) above
    // BLUAI (25, −3.0) that looked irrational to readers. Ranking is now
    // health-first lexicographic:
    //   Strongest → healthScore DESC, tiebreak scoreChange DESC
    //   Weakest   → healthScore ASC, tiebreak scoreChange ASC (biggest drop first)
    // The two visible columns fully determine the order. The BULLISH/BEARISH
    // direction filter (same classifyDirection mirror as top-recommendations)
    // is kept so a high-health coin that is falling hard never tops the
    // green list, and the watchOnly fill preserves relative-strength/weakness
    // semantics under the same ordering.
    const moverRows = await db
      .select({
        coinId: healthScores.coinId,
        healthScore: healthScores.healthScore,
        scoreChange: healthScores.scoreChange,
        signal: recommendations.signal,
        trendScore: features.trendScore,
        momentumScore: features.momentumScore,
        symbol: coins.symbol,
        name: coins.name,
      })
      .from(healthScores)
      .innerJoin(coins, eq(coins.id, healthScores.coinId))
      .leftJoin(
        recommendations,
        and(
          eq(recommendations.coinId, healthScores.coinId),
          eq(recommendations.date, dataDate)
        )
      )
      .leftJoin(
        features,
        and(
          eq(features.coinId, healthScores.coinId),
          eq(features.date, dataDate)
        )
      )
      .where(and(eq(healthScores.date, dataDate), eq(coins.isActive, true)));

    // Mirror of classifyDirection in top-recommendations/route.ts
    const moverDirection = (
      signal: string,
      health: number,
      change: number | null
    ): "BULLISH" | "BEARISH" => {
      if (signal === "WEAK" || signal === "CAUTION") return "BEARISH";
      if (change !== null && change <= -3) return "BEARISH";
      if (health < 50) return "BEARISH";
      return "BULLISH";
    };

    const moverScored = moverRows.map((r) => {
      const health = r.healthScore ?? 0;
      const change = r.scoreChange ?? 0;
      const direction = moverDirection(r.signal ?? "OBSERVE", health, r.scoreChange);
      return { ...r, direction, health, change };
    });

    type MoverEntry = { row: (typeof moverScored)[number]; watchOnly: boolean };

    // Strongest = healthiest BULLISH coins; ties broken by today's gain.
    const topMoversData: MoverEntry[] = moverScored
      .filter((s) => s.direction === "BULLISH")
      .sort((a, b) => b.health - a.health || b.change - a.change)
      .slice(0, 5)
      .map((s) => ({ row: s, watchOnly: false }));
    if (topMoversData.length < 5) {
      const chosenIds = new Set(topMoversData.map((e) => e.row.coinId));
      const padPool = moverScored
        .filter((s) => !chosenIds.has(s.coinId))
        .sort((a, b) => b.health - a.health || b.change - a.change);
      for (const s of padPool) {
        if (topMoversData.length >= 5) break;
        topMoversData.push({ row: s, watchOnly: true });
      }
    }

    // Weakest = least healthy BEARISH coins; ties broken by today's drop
    // (most negative change first).
    const weakestCoinsData: MoverEntry[] = moverScored
      .filter((s) => s.direction === "BEARISH")
      .sort((a, b) => a.health - b.health || a.change - b.change)
      .slice(0, 5)
      .map((s) => ({ row: s, watchOnly: false }));
    if (weakestCoinsData.length < 5) {
      const chosenIds = new Set([
        ...topMoversData.map((e) => e.row.coinId),
        ...weakestCoinsData.map((e) => e.row.coinId),
      ]);
      const padPool = moverScored
        .filter((s) => !chosenIds.has(s.coinId))
        .sort((a, b) => a.health - b.health || a.change - b.change);
      for (const s of padPool) {
        if (weakestCoinsData.length >= 5) break;
        weakestCoinsData.push({ row: s, watchOnly: true });
      }
    }

    // Get source status
    const sourceStatusData = await db
      .select()
      .from(sourceStatus)
      .where(sql`${sourceStatus.coinId} IS NULL`)
      .orderBy(desc(sourceStatus.lastAttempt));

    type SourceState = { status: "OK" | "PARTIAL" | "FAILED"; lastSuccess: string | null; recordsCollected: number };
    const sourceStatusMap: Record<string, SourceState> = {
      binance_spot: { status: "OK", lastSuccess: null, recordsCollected: 0 },
      binance_futures: { status: "OK", lastSuccess: null, recordsCollected: 0 },
      coingecko: { status: "OK", lastSuccess: null, recordsCollected: 0 },
    };

    for (const status of sourceStatusData) {
      if (status.source in sourceStatusMap) {
        const normalized: SourceState["status"] =
          status.status === "OK" || status.status === "PARTIAL" || status.status === "FAILED"
            ? status.status
            : "FAILED";
        sourceStatusMap[status.source] = {
          status: normalized,
          lastSuccess: status.lastSuccess?.toISOString() || null,
          recordsCollected: status.recordsCollected || 0,
        };
      }
    }

    // Report permalink chỉ cần số liệu của ngày: bỏ digest/open picks để không
    // kéo thêm query và không hiển thị dữ liệu "hiện tại" lẫn vào bản in.
    const digest = requestedDate ? [] : await buildDigest(narrativeSummaries, dataDate);
    const [openPicksResult, openPickOutcomes] = requestedDate
      ? [{ picks: [], anomalies: 0 }, emptyOpenPickOutcomes()]
      : await Promise.all([
          loadOpenPicks(dataDate, today),
          loadOpenPickOutcomes(dataDate),
        ]);

    return {
      date: today,
      // SQ-FIX: the business date of the rows actually being shown, so the
      // UI can label the report "data as of ..." when it is not today.
      dataAsOf: dataDate,
      dataIsStale,
      narratives: narrativeSummaries,
      sourceStatus: {
        binanceSpot: sourceStatusMap.binance_spot,
        binanceFutures: sourceStatusMap.binance_futures,
        coingecko: sourceStatusMap.coingecko,
        lastUpdate: new Date().toISOString(),
      },
      topMovers: topMoversData.map(({ row: c, watchOnly }) => ({
        id: c.coinId,
        symbol: c.symbol,
        name: c.name,
        healthScore: c.healthScore,
        scoreChange: c.scoreChange || 0,
        narrativeId: null,
        narrativeName: null,
        watchOnly,
      })),
      weakestCoins: weakestCoinsData.map(({ row: c, watchOnly }) => ({
        id: c.coinId,
        symbol: c.symbol,
        name: c.name,
        healthScore: c.healthScore,
        scoreChange: c.scoreChange || 0,
        narrativeId: null,
        narrativeName: null,
        watchOnly,
      })),
      alertCount: 0,
      digest,
      openPicks: openPicksResult.picks,
      openPicksAnomalies: openPicksResult.anomalies,
      openPickOutcomes,
      lastUpdate: new Date().toISOString(),
    } satisfies DashboardData;
  } catch (error) {
    console.error("Dashboard data error:", error);
    throw error;
  }
}

/**
 * Chọn ngày dữ liệu cho dashboard/bản in. Requested date thắng ngày mới nhất;
 * prevDate luôn là ngày trước dataDate (theo giờ VN) để so scoreChange.
 */
export function resolveDashboardDates(input: {
  today: string;
  yesterday: string;
  latestHealthDate: string | null;
  requestedDate: string | null;
}): { dataDate: string; prevDate: string; dataIsStale: boolean } {
  const { today, yesterday, latestHealthDate, requestedDate } = input;
  if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    throw new Error(`Invalid dashboard date: ${requestedDate}`);
  }
  const dataDate = requestedDate ?? latestHealthDate ?? today;
  const prevDate = requestedDate
    ? getBusinessDate(new Date(new Date(`${requestedDate}T00:00:00+07:00`).getTime() - 86_400_000))
    : latestHealthDate
      ? getBusinessDate(
          new Date(new Date(`${latestHealthDate}T00:00:00+07:00`).getTime() - 86_400_000)
        )
      : yesterday;
  return { dataDate, prevDate, dataIsStale: dataDate !== today };
}

/** 3–5 thay đổi đáng chú ý của ngày: narrative, cụm radar, catalyst. */
export async function buildDigest(
  narrativeSummaries: NarrativeSummary[],
  dataDate: string
): Promise<DashboardDigestItem[]> {
  const items: DashboardDigestItem[] = buildNarrativeDigestItems(narrativeSummaries);

  // Cụm radar: so batch mới nhất với batch trước đó cho mỗi side.
  try {
    const [row] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, "radar.cluster.history"))
      .limit(1);
    const batches = Array.isArray(row?.value)
      ? (row.value as { at?: unknown; side?: unknown; clusters?: unknown }[])
      : [];
    const clusterEvents: ClusterEvent[] = [];
    for (const side of ["gainer", "loser"] as const) {
      const sideBatches = batches
        .filter((b) => b.side === side && typeof b.at === "string" && Array.isArray(b.clusters))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const latest = sideBatches[sideBatches.length - 1];
      const previous = sideBatches[sideBatches.length - 2];
      if (!latest || !previous) continue;
      clusterEvents.push(
        ...detectClusterEvents(
          previous.clusters as ClusterHistoryEntry[],
          latest.clusters as ClusterHistoryEntry[]
        )
      );
    }
    // Ưu tiên sự kiện có tác động lớn (cụm mới/size, mức đổi mạnh) thay vì
    // lấy hai sự kiện cuối theo thứ tự detect.
    const clusterImpact = (event: ClusterEvent) =>
      event.type === "new" ? (event.size ?? 0) * 10 : Math.abs(event.deltaPct ?? 0);
    for (const event of [...clusterEvents].sort((a, b) => clusterImpact(b) - clusterImpact(a)).slice(0, 2)) {
      items.push(describeClusterEvent(event));
    }
  } catch (error) {
    console.warn("Digest cluster history lỗi:", error);
  }

  // Catalyst 48h gần nhất.
  try {
    const since = new Date(Date.now() - 48 * 3600 * 1000);
    const events = await db
      .select({
        type: catalystEvents.type,
        title: catalystEvents.title,
        symbols: catalystEvents.symbols,
        publishedAt: catalystEvents.publishedAt,
      })
      .from(catalystEvents)
      .where(gte(catalystEvents.publishedAt, since))
      .orderBy(desc(catalystEvents.publishedAt), asc(catalystEvents.id))
      .limit(6);
    const seenTitles = new Set<string>();
    for (const event of events) {
      const key = event.title.trim().toLowerCase();
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      if (seenTitles.size > 2) break;
      const symbols = Array.isArray(event.symbols) ? event.symbols.slice(0, 3).join(", ") : "";
      items.push({
        kind: "catalyst",
        text: `${event.type.replace(/_/g, " ")}${symbols ? ` · ${symbols}` : ""} — ${event.title}`,
        href: "/radar",
      });
    }
  } catch (error) {
    console.warn("Digest catalyst lỗi:", error);
  }

  // Gắn thêm ngày để UI phân biệt "hôm nay" với dữ liệu cũ.
  if (items.length === 0) {
    items.push({
      kind: "narrative",
      text: `Chưa có thay đổi đáng chú ý cho ngày dữ liệu ${dataDate}.`,
      href: "/radar",
    });
  }
  return items.slice(0, 5);
}

/** Pick còn PENDING trong 14 ngày gần nhất + diễn biến giá tới ngày dữ liệu. */
export async function loadOpenPicks(
  dataDate: string,
  today: string
): Promise<{ picks: OpenPick[]; anomalies: number }> {
  const cutoff = new Date(Date.parse(`${dataDate}T00:00:00Z`) - 14 * 86400_000)
    .toISOString()
    .slice(0, 10);
  try {
    const rows = await db
      .select({
        coinId: topRecommendationPicks.coinId,
        dataDate: topRecommendationPicks.dataDate,
        symbol: topRecommendationPicks.symbol,
        direction: topRecommendationPicks.direction,
        entryMid: topRecommendationPicks.entryMid,
        tp1: topRecommendationPicks.tp1,
        stopLoss: topRecommendationPicks.stopLoss,
      })
      .from(topRecommendationPicks)
      .where(
        and(
          eq(topRecommendationPicks.hasSetup, true),
          eq(topRecommendationPicks.pickKind, "GENUINE"),
          eq(topRecommendationPicks.backtestStatus, "PENDING"),
          gte(topRecommendationPicks.dataDate, cutoff)
        )
      )
      .orderBy(desc(topRecommendationPicks.dataDate), topRecommendationPicks.slot)
      .limit(6);

    // Giá mới nhất mỗi coin, tách khỏi query pick: subquery tương quan trong
    // select của Drizzle từng trả close của coin khác (ONDO cho BLESS), nên
    // dùng DISTINCT ON rồi ghép theo coinId ở JS.
    const coinIds = Array.from(new Set(rows.map((row) => row.coinId)));
    const priceRows = coinIds.length
      ? await db
          .selectDistinctOn([marketPriceDaily.coinId], {
            coinId: marketPriceDaily.coinId,
            close: marketPriceDaily.close,
          })
          .from(marketPriceDaily)
          .where(inArray(marketPriceDaily.coinId, coinIds))
          .orderBy(marketPriceDaily.coinId, desc(marketPriceDaily.date))
      : [];
    const closeByCoin = new Map(priceRows.map((row) => [row.coinId, row.close]));

    const result = toOpenPicks(
      rows.map((row) => ({ ...row, currentPrice: closeByCoin.get(row.coinId) ?? null })),
      today
    );
    // Không chỉ ẩn khỏi UI: log đủ chi tiết để tìm nguyên nhân (thường là sai
    // đơn vị giá ở nguồn) thay vì để lỗi dữ liệu tiếp diễn âm thầm.
    if (result.anomalyDetails.length > 0) {
      console.warn(
        "dashboard.open-picks.anomaly",
        JSON.stringify({
          dataDate,
          total: rows.length,
          hidden: result.anomalyDetails.length,
          details: result.anomalyDetails,
        })
      );
    }
    return { picks: result.picks, anomalies: result.anomalies };
  } catch (error) {
    console.warn("Open picks lỗi:", error);
    return { picks: [], anomalies: 0 };
  }
}

export interface OpenPickOutcomesResult {
  tp1: number;
  tp2: number;
  sl: number;
  expired: number;
  total: number;
}

export function emptyOpenPickOutcomes(): OpenPickOutcomesResult {
  return { tp1: 0, tp2: 0, sl: 0, expired: 0, total: 0 };
}

/** Kết quả các pick đã chốt trong cùng cửa sổ 14 ngày với open picks. */
export async function loadOpenPickOutcomes(
  dataDate: string
): Promise<OpenPickOutcomesResult> {
  const cutoff = new Date(Date.parse(`${dataDate}T00:00:00Z`) - 14 * 86400_000)
    .toISOString()
    .slice(0, 10);
  try {
    const rows = await db
      .select({ status: topRecommendationPicks.backtestStatus })
      .from(topRecommendationPicks)
      .where(
        and(
          gte(topRecommendationPicks.dataDate, cutoff),
          inArray(topRecommendationPicks.backtestStatus, [
            "TP1_WIN",
            "TP2_WIN",
            "SL_LOSS",
            "EXPIRED",
          ])
        )
      );
    const outcomes = emptyOpenPickOutcomes();
    for (const row of rows) {
      if (row.status === "TP1_WIN") outcomes.tp1 += 1;
      else if (row.status === "TP2_WIN") outcomes.tp2 += 1;
      else if (row.status === "SL_LOSS") outcomes.sl += 1;
      else if (row.status === "EXPIRED") outcomes.expired += 1;
    }
    outcomes.total = outcomes.tp1 + outcomes.tp2 + outcomes.sl + outcomes.expired;
    return outcomes;
  } catch (error) {
    console.warn("Open pick outcomes lỗi:", error);
    return emptyOpenPickOutcomes();
  }
}

// ─── Building blocks tách riêng để test không cần DB ─────

export interface NarrativeCoinRow {
  id: number;
  symbol: string;
  name: string;
}

export interface NarrativeCoinHealthRow {
  coinId: number;
  date: string;
  healthScore: number;
}

/**
 * Tra coin + health cho topCoin/weakestCoin. Chỉ nhận health của đúng
 * `dataDate`; thiếu dòng thì trả null (không bịa 0).
 */
export function buildNarrativeCoinLookup(
  coinRows: NarrativeCoinRow[],
  healthRows: NarrativeCoinHealthRow[],
  dataDate: string
): (coinId: number | null) => CoinBasic | null {
  const coinById = new Map(coinRows.map((coin) => [coin.id, coin]));
  const healthByCoin = new Map(
    healthRows.filter((row) => row.date === dataDate).map((row) => [row.coinId, row.healthScore])
  );
  return (coinId) => {
    if (coinId == null) return null;
    const coin = coinById.get(coinId);
    const health = healthByCoin.get(coinId);
    if (!coin || health == null) return null;
    return { id: coin.id, symbol: coin.symbol, name: coin.name, healthScore: health };
  };
}

/** Top 3 narrative đổi ≥2 điểm, xếp theo mức đổi tuyệt đối. */
export function buildNarrativeDigestItems(
  narrativeSummaries: NarrativeSummary[]
): DashboardDigestItem[] {
  return narrativeSummaries
    .filter((n) => n.healthScore != null && n.scoreChange != null && Math.abs(n.scoreChange) >= 2)
    .sort((a, b) => Math.abs(b.scoreChange ?? 0) - Math.abs(a.scoreChange ?? 0))
    .slice(0, 3)
    .map((narrative) => {
      const change = narrative.scoreChange ?? 0;
      return {
        kind: "narrative" as const,
        text: `${narrative.name} ${change > 0 ? "tăng" : "giảm"} ${Math.abs(change).toFixed(1)} điểm sức khoẻ (còn ${narrative.healthScore?.toFixed(0)}).`,
        href: `/narrative/${narrative.id}`,
      };
    });
}

/** Một sự kiện cụm → dòng digest. `label` đã có tiền tố "Cụm …". */
export function describeClusterEvent(event: ClusterEvent): DashboardDigestItem {
  const textByType: Record<ClusterEvent["type"], string> = {
    new: `${event.label} mới xuất hiện (${event.size} coin, leader ${event.leader ?? "—"}).`,
    "leader-change": `${event.label} đổi leader: ${event.previousLeader ?? "—"} → ${event.leader ?? "—"}.`,
    strengthening: `${event.label} mạnh lên ${Math.abs(event.deltaPct ?? 0)}% trong lượt quét gần nhất.`,
    weakening: `${event.label} yếu đi ${Math.abs(event.deltaPct ?? 0)}% trong lượt quét gần nhất.`,
  };
  return { kind: "cluster", text: textByType[event.type], href: "/radar" };
}

export interface OpenPickRow {
  coinId?: number;
  dataDate: string;
  symbol: string;
  direction: string;
  entryMid: string | null;
  tp1: string | null;
  stopLoss: string | null;
  currentPrice: string | null;
}

/**
 * Giá lệch quá 4× (hoặc nhỏ hơn 1/4) so với entry trong ≤14 ngày là dấu hiệu
 * đổi đơn vị giá / dữ liệu lẫn — ẩn khỏi bảng thay vì hiển thị +1590%.
 */
export const OPEN_PICK_MAX_PRICE_RATIO = 4;
/** |% so entry| từ mức này trở lên vẫn hiển thị nhưng phải gắn cảnh báo. */
export const OPEN_PICK_LARGE_MOVE_PCT = 25;

/**
 * Lãi/lỗ theo hướng pick. Với BEARISH, giá tăng là lỗ nên phải đảo dấu —
 * không được tô xanh chỉ vì pctFromEntry dương.
 */
export function directionPnlPct(
  direction: string,
  entry: number | null,
  price: number | null
): number | null {
  if (entry == null || entry <= 0 || price == null) return null;
  const move = ((price - entry) / entry) * 100;
  return +(direction === "BEARISH" ? -move : move).toFixed(2);
}

/** Setup sai chiều (TP/SL đặt ngược) = dữ liệu lỗi, không phải một pick thật. */
function setupContradictsDirection(
  direction: string,
  entry: number | null,
  tp1: number | null,
  stopLoss: number | null
): boolean {
  if (entry == null || entry <= 0) return false;
  if (direction === "BULLISH") {
    return (tp1 != null && tp1 <= entry) || (stopLoss != null && stopLoss >= entry);
  }
  if (direction === "BEARISH") {
    return (tp1 != null && tp1 >= entry) || (stopLoss != null && stopLoss <= entry);
  }
  return false;
}

export interface OpenPickAnomalyDetail {
  coinId: number | null;
  symbol: string;
  dataDate: string;
  reason: "price-scale" | "setup-direction";
  entry: number | null;
  price: number | null;
}

export function toOpenPicks(rows: OpenPickRow[], today: string): {
  picks: OpenPick[];
  anomalies: number;
  anomalyDetails: OpenPickAnomalyDetail[];
} {
  const picks: OpenPick[] = [];
  const anomalyDetails: OpenPickAnomalyDetail[] = [];
  let anomalies = 0;

  for (const row of rows) {
    const detail = (reason: OpenPickAnomalyDetail["reason"], entry: number | null, price: number | null) => ({
      coinId: row.coinId ?? null,
      symbol: row.symbol,
      dataDate: row.dataDate,
      reason,
      entry,
      price,
    });
    const entry = row.entryMid != null ? Number(row.entryMid) : null;
    const price = row.currentPrice != null ? Number(row.currentPrice) : null;
    const tp1 = row.tp1 != null ? Number(row.tp1) : null;
    const sl = row.stopLoss != null ? Number(row.stopLoss) : null;

    if (entry != null && entry > 0 && price != null && price > 0) {
      const ratio = price / entry;
      if (ratio > OPEN_PICK_MAX_PRICE_RATIO || ratio < 1 / OPEN_PICK_MAX_PRICE_RATIO) {
        anomalies += 1;
        anomalyDetails.push(detail("price-scale", entry, price));
        continue;
      }
    }
    if (setupContradictsDirection(row.direction, entry, tp1, sl)) {
      anomalies += 1;
      anomalyDetails.push(detail("setup-direction", entry, price));
      continue;
    }

    const pct = (target: number | null) =>
      price != null && price > 0 && target != null
        ? +(((target - price) / price) * 100).toFixed(2)
        : null;

    picks.push({
      coinId: row.coinId,
      dataDate: row.dataDate,
      symbol: row.symbol,
      direction: row.direction,
      entryMid: entry,
      currentPrice: price,
      pctFromEntry:
        entry != null && entry > 0 && price != null
          ? +(((price - entry) / entry) * 100).toFixed(2)
          : null,
      pnlPct: directionPnlPct(row.direction, entry, price),
      tp1Pct: pct(tp1),
      slPct: pct(sl),
      daysOpen: Math.max(0, Math.round((Date.parse(today) - Date.parse(row.dataDate)) / 86400_000)),
      expiresInDays: Math.max(
        0,
        14 - Math.max(0, Math.round((Date.parse(today) - Date.parse(row.dataDate)) / 86400_000))
      ),
      largeMove:
        entry != null && entry > 0 && price != null
          ? Math.abs(((price - entry) / entry) * 100) >= OPEN_PICK_LARGE_MOVE_PCT
          : false,
    });
  }

  return { picks, anomalies, anomalyDetails };
}
