import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  coins,
  marketPriceDaily,
  coinMetrics,
  sourceStatus,
  features,
  healthScores,
  recommendations,
  narrativeHealth,
  featureVersions,
  coinNarratives,
  narratives,
  schedulerLogs,
  scoreConfigs,
  morningSnapshots,
  indicators,
  recommendationRules,
  morningSnapshotHeaders,
  morningSnapshotCoins,
  morningSnapshotNarratives,
} from "@/db/schema";
import { eq, and, desc, sql, gte } from "drizzle-orm";
import {
  fetchBinanceSpotKlines,
  fetchBinanceFuturesKlines,
  fetchBinanceFuturesMetrics,
  fetchBinanceOIHistory,
  fetchBinanceSpotTicker,
  fetchBinanceFuturesTicker,
  checkBinanceSpotSymbol,
  checkBinanceFuturesSymbol,
} from "@/lib/collectors/binance";
import { fetchCoinGeckoMarkets } from "@/lib/collectors/coingecko";

import { runFeatureEngine, calculateHealthScore, getRecommendationSignal, generateRecommendationReason } from "@/lib/features/engine";
import { getHealthStatus, getBusinessDate, getYesterdayBusinessDate } from "@/lib/utils";
import { resolveActiveP6Version } from "@/lib/p6/version-resolver";
import { ruleVersionService } from "@/lib/services/rule-version.service";
import { indicatorService } from "@/lib/services/indicator.service";
import { ruleEngineService } from "@/lib/services/rule-engine.service";
import { snapshotService } from "@/lib/services/snapshot.service";
import { evaluateKlineObservationQualityBatch } from "@/lib/p6/ingestion/kline-quality-batch-hook";
import { processSingleCoin } from "@/lib/p6/refresh/coin-processor";
import { calculateWeightedNarrativeHealth, type CoinHealthData } from "@/lib/scoring/narrative-health";
import { KlineData } from "@/lib/technical-analysis/types";
import { runSnapshotGeneration, type NarrativeMembershipData, type SnapshotRunResult } from "@/lib/p6/snapshot/service";
import { SNAPSHOT_V1_VERSION } from "@/lib/p6/snapshot/types";
import {
  REFRESH_COIN_CONCURRENCY,
  runCoinProcessingStep,
} from "@/lib/refresh/steps/coin-processing";
import {
  buildGlobalSourceStatusRows,
  buildRefreshCompletionDetails,
  type P6DownstreamCompletionDetails,
  type P6DownstreamErrorSummary,
} from "@/lib/refresh/steps/finalize";
import {
  runP3PostRefreshStep,
  runP5PostRefreshStep,
} from "@/lib/refresh/steps/post-refresh";
import { buildCoinSnapshotInputs } from "@/lib/refresh/steps/snapshot";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import { evaluateRequestGuard } from "@/lib/env/runtime-guard";
import { authorizeSchedulerRequest, schedulerUnauthorized } from "@/lib/env/scheduler-token";
import {
  buildDerivativeDegradedMessage,
  shouldSkipPublishing,
  summarizeCoverage,
} from "@/lib/p6/ingestion/source-degradation";

// Business timezone constant (must match utils.ts)
const BUSINESS_TIMEZONE = "Asia/Ho_Chi_Minh";

export const dynamic = "force-dynamic";
// Pipeline chạy 6–17 phút. `maxDuration` chỉ có hiệu lực trên serverless; đặt
// cao để Vercel/Netlify không kill giữa lượt (self-hosted bỏ qua giá trị này).
export const maxDuration = 300;

// REFRESH-LOCK: một lock DUY NHẤT cho mọi nguồn kích hoạt. Trước đây lock tra
// theo `jobName`, nên cron (`daily_refresh`) và nút Admin (`manual_refresh`)
// chạy song song được — mỗi lượt lại gọi Square pipeline nên có thể đăng trùng
// bài. Stale 15' cũng ngắn hơn pipeline 6–17', khiến lượt sau chen vào giữa.
const REFRESH_LOCK_TIMEOUT = 30 * 60 * 1000; // 30 minutes

/**
 * REFRESH-LOCK-ATOMIC: chiếm lượt refresh bằng MỘT câu lệnh nguyên tử.
 *
 * Advisory lock (`pg_try_advisory_lock`) không dùng được ở đây: lock gắn theo
 * session, còn `db` là pool — hai request đồng thời có thể rơi vào cùng một
 * connection và cả hai đều “acquire” thành công (lock reentrant theo session).
 * Đã tái hiện: 2 POST song song → 2 dòng STARTED, cả hai pipeline cùng chạy.
 *
 * Cách mới dựa vào partial unique index `scheduler_logs_single_started`
 * (status = 'STARTED', bỏ qua job_name `*_trigger` của wrapper FastAPI):
 *   1. dòng STARTED quá 30 phút bị đánh FAILED (tự hồi sau crash),
 *   2. INSERT dòng STARTED mới; nếu đã có lượt đang chạy, ON CONFLICT DO NOTHING
 *      không trả về dòng nào → request này nhận 409.
 * Một statement duy nhất nên atomic với mọi connection và mọi instance.
 */
async function claimRefreshSlot(
  jobName: string
): Promise<{ id: number } | null> {
  try {
    const result = await db.execute(sql`
      WITH reclaimed AS (
        UPDATE scheduler_logs
           SET status = 'FAILED',
               completed_at = now(),
               error_message = 'Stale lock — refresh đã bị treo quá thời gian cho phép.'
         WHERE status = 'STARTED'
           AND started_at < now() - (${REFRESH_LOCK_TIMEOUT}::int * interval '1 millisecond')
      )
      INSERT INTO scheduler_logs (job_name, status, started_at)
      VALUES (${jobName}, 'STARTED', now())
      ON CONFLICT DO NOTHING
      RETURNING id
    `);

    const rows = (result as unknown as { rows?: Array<{ id?: number }> }).rows ?? [];
    const id = rows[0]?.id;
    return typeof id === "number" ? { id } : null;
  } catch (error) {
    console.warn("[REFRESH-LOCK] claim failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

// Thông tin lượt đang chạy, để 409 trả về lý do rõ ràng.
async function describeActiveRefresh(): Promise<any> {
  const [activeJob] = await db
    .select()
    .from(schedulerLogs)
    .where(and(
      eq(schedulerLogs.status, "STARTED"),
      sql`${schedulerLogs.jobName} NOT LIKE '%\\_trigger'`
    ))
    .orderBy(desc(schedulerLogs.startedAt))
    .limit(1);

  return activeJob
    ? {
        jobName: activeJob.jobName,
        startedAt: activeJob.startedAt.toISOString(),
        jobId: activeJob.id,
      }
    : undefined;
}


// POST - Trigger data refresh
export async function POST(request: NextRequest) {
  // ENV-GUARD-01: refresh ghi DB production và kích hoạt Square pipeline
  // (đăng bài thật). Chỉ chạy ở production + hostname được allowlist.
  const blocked = runtimeGuardResponse(request, "scheduler");
  if (blocked) return blocked;

  // SCHEDULER-AUTH: guard chỉ kiểm Host — trên host production, bất kỳ ai gọi
  // được endpoint cũng chạy được pipeline 6–17 phút. Chấp nhận đúng 3 nguồn:
  // token FastAPI (SCHEDULER_REFRESH_TOKEN), admin session (nút Refresh Data),
  // hoặc APP_ENV=development (DB dev/test trên loopback, guard đã kiểm).
  // Không có ngoại lệ loopback ở lớp token: `Host: localhost` do client tự đặt.
  const auth = await authorizeSchedulerRequest(request);
  if (!auth.ok) {
    return schedulerUnauthorized(auth);
  }

  const startTime = Date.now();
  const now = new Date();
  const today = getBusinessDate();
  const yesterday = getYesterdayBusinessDate();

  // Get job name from request body, default to manual_refresh
  const body = await request.json().catch(() => ({}));
  const jobName = body.jobName || "manual_refresh";
  
  // REFRESH-LOCK-ATOMIC: claim lượt chạy + tạo dòng scheduler_logs trong một
  // statement. Không còn bước check-then-insert và không còn advisory lock.
  const claim = await claimRefreshSlot(jobName);
  if (!claim) {
    return NextResponse.json(
      {
        success: false,
        error: "Refresh already in progress",
        details: await describeActiveRefresh(),
      },
      { status: 409 }
    );
  }
  const logEntry = { id: claim.id };

  try {
    // Get active rule version (P0B) - must be available before processing
    const activeVersion = await ruleVersionService.getActiveVersion();

    // Get all active coins
    const activeCoins = await db
      .select()
      .from(coins)
      .where(eq(coins.isActive, true));

    if (activeCoins.length === 0) {
      // REFRESH-LOCK: phải đóng dòng STARTED trước khi trả về. Bỏ qua bước này
      // khiến 30 phút tiếp theo mọi lượt refresh (kể cả cron) đều 409 dù không
      // có pipeline nào đang chạy.
      await db
        .update(schedulerLogs)
        .set({
          status: "COMPLETED",
          completedAt: new Date(),
          duration: Math.round((Date.now() - startTime) / 1000),
          recordsProcessed: 0,
          details: { reason: "no_active_coins" },
        })
        .where(eq(schedulerLogs.id, logEntry.id));

      return NextResponse.json({
        success: true,
        data: {
          message: "No active coins to refresh",
          coinsProcessed: 0,
        },
      });
    }

    // Get or create feature version
    let [featureVersion] = await db
      .select()
      .from(featureVersions)
      .where(eq(featureVersions.isActive, true))
      .limit(1);

    if (!featureVersion) {
      [featureVersion] = await db
        .insert(featureVersions)
        .values({
          version: 1,
          description: "Initial version - pandas-equivalent calculations",
          isActive: true,
        })
        .returning();
    }

    // P6-VERSION-01: Resolve active P6 feature algorithm version
    const p6FeatureVersion = await resolveActiveP6Version();

    // Get score configs
    const configsData = await db
      .select()
      .from(scoreConfigs)
      .where(eq(scoreConfigs.isActive, true));

    const healthWeights = {
      trend: 0.35,
      derivative: 0.35,
      volume: 0.2,
      momentum: 0.1,
    };

    const confidenceWeights = {
      binance_spot: 0.4,
      binance_futures: 0.4,
      coingecko: 0.2,
    };

    for (const config of configsData) {
      if (config.configKey === "health_weights" && typeof config.configValue === "object") {
        Object.assign(healthWeights, config.configValue);
      }
      if (config.configKey === "confidence_weights" && typeof config.configValue === "object") {
        Object.assign(confidenceWeights, config.configValue);
      }
    }

    // Collect CoinGecko data for FDV only
    const coingeckoIds = activeCoins
      .filter((c) => c.coingeckoId)
      .map((c) => c.coingeckoId as string);

    let coingeckoData: Awaited<ReturnType<typeof fetchCoinGeckoMarkets>> = new Map();
    let coingeckoOk = false;

    if (coingeckoIds.length > 0) {
      try {
        coingeckoData = await fetchCoinGeckoMarkets(coingeckoIds);
        coingeckoOk = coingeckoData.size > 0;
      } catch (error) {
        console.error("CoinGecko collection failed:", error);
      }
    }

    // P6-PERF-03: Process all coins in parallel with bounded concurrency.
    // Bước này được tách ra `steps/coin-processing.ts` để test riêng phần
    // tổng hợp kết quả + data-quality gate.
    const { coinsProcessed, errors, derivativeCoverage } =
      await runCoinProcessingStep({
        activeCoins,
        concurrency: REFRESH_COIN_CONCURRENCY,
        processCoin: (coin) =>
          processSingleCoin(coin, {
            today,
            yesterday,
            healthWeights,
            confidenceWeights,
            activeVersion,
            featureVersion,
            p6FeatureVersion,
            coingeckoData,
          }),
      });

    // Calculate narrative health scores
    const activeNarratives = await db
      .select()
      .from(narratives)
      .where(eq(narratives.isActive, true));

    for (const narrative of activeNarratives) {
      try {
        const coinsInNarrative = await db
          .select({
            coinId: coinNarratives.coinId,
          })
          .from(coinNarratives)
          .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
          .where(and(eq(coinNarratives.narrativeId, narrative.id), eq(coins.isActive, true)));

        if (coinsInNarrative.length === 0) continue;

        const coinIds = coinsInNarrative.map((c) => c.coinId);

        const coinHealthScores = await db
          .select({
            coinId: healthScores.coinId,
            healthScore: healthScores.healthScore,
            confidenceScore: healthScores.confidenceScore,
          })
          .from(healthScores)
          .where(
            and(
              eq(healthScores.date, today),
              sql`${healthScores.coinId} IN (${sql.join(
                coinIds.map((id) => sql`${id}`),
                sql`, `
              )})`
            )
          );

        if (coinHealthScores.length === 0) continue;

        // Fetch market cap for each coin from coin_metrics (latest available for today)
        const coinIdsForMcap = coinHealthScores.map((c) => c.coinId);
        const coinMetricsRows = await db
          .select({
            coinId: coinMetrics.coinId,
            marketCap: coinMetrics.marketCap,
          })
          .from(coinMetrics)
          .where(
            and(
              eq(coinMetrics.date, today),
              sql`${coinMetrics.coinId} IN (${sql.join(
                coinIdsForMcap.map((id) => sql`${id}`),
                sql`, `
              )})`
            )
          );

        // Build a map of coinId -> marketCap (take the first non-null market cap)
        const mcapMap = new Map<number, number | null>();
        for (const row of coinMetricsRows) {
          if (!mcapMap.has(row.coinId)) {
            mcapMap.set(row.coinId, row.marketCap ? parseFloat(row.marketCap) : null);
          }
        }

        // Build CoinHealthData[] for weighted calculation
        const coinScores: CoinHealthData[] = coinHealthScores.map((c) => ({
          coinId: c.coinId,
          symbol: activeCoins.find((ac) => ac.id === c.coinId)?.symbol ?? `coin_${c.coinId}`,
          healthScore: c.healthScore,
          confidenceScore: c.confidenceScore ?? 0,
          marketCap: mcapMap.get(c.coinId) ?? null,
        }));

        // Get previous narrative health
        const [prevNarrativeHealth] = await db
          .select()
          .from(narrativeHealth)
          .where(
            and(eq(narrativeHealth.narrativeId, narrative.id), eq(narrativeHealth.date, yesterday))
          )
          .limit(1);

        // Calculate weighted narrative health (P0A - replaces simple average)
        const narrativeHealthResult = calculateWeightedNarrativeHealth(
          narrative.id,
          today,
          coinScores,
          activeVersion.id,
          prevNarrativeHealth?.healthScore
        );

        await db
          .insert(narrativeHealth)
          .values({
            narrativeId: narrative.id,
            date: today,
            healthScore: narrativeHealthResult.healthScore,
            previousScore: prevNarrativeHealth?.healthScore || null,
            scoreChange: narrativeHealthResult.scoreChange,
            status: narrativeHealthResult.status,
            coinCount: coinHealthScores.length,
            topCoinId: narrativeHealthResult.topCoinId,
            weakestCoinId: narrativeHealthResult.weakestCoinId,
            avgConfidence: narrativeHealthResult.avgConfidence,
            coinBreakdown: coinHealthScores.map((c) => ({
              coinId: c.coinId,
              score: c.healthScore,
              weight: narrativeHealthResult.weightDetails[
                activeCoins.find((ac) => ac.id === c.coinId)?.symbol ?? `coin_${c.coinId}`
              ]?.weight ?? (1 / coinHealthScores.length),
            })),
            ruleVersionId: activeVersion.id,
            weightingMethod: narrativeHealthResult.weightingMethod,
            weightDetails: narrativeHealthResult.weightDetails,
          })
          .onConflictDoUpdate({
            target: [narrativeHealth.narrativeId, narrativeHealth.date],
            set: {
              healthScore: narrativeHealthResult.healthScore,
              previousScore: prevNarrativeHealth?.healthScore || null,
              scoreChange: narrativeHealthResult.scoreChange,
              status: narrativeHealthResult.status,
              coinCount: coinHealthScores.length,
              topCoinId: narrativeHealthResult.topCoinId,
              weakestCoinId: narrativeHealthResult.weakestCoinId,
              avgConfidence: narrativeHealthResult.avgConfidence,
              coinBreakdown: coinHealthScores.map((c) => ({
                coinId: c.coinId,
                score: c.healthScore,
                weight: narrativeHealthResult.weightDetails[
                  activeCoins.find((ac) => ac.id === c.coinId)?.symbol ?? `coin_${c.coinId}`
                ]?.weight ?? (1 / coinHealthScores.length),
              })),
              ruleVersionId: activeVersion.id,
              weightingMethod: narrativeHealthResult.weightingMethod,
              weightDetails: narrativeHealthResult.weightDetails,
            },
          });
      } catch (error) {
        console.error(`Error calculating narrative health for ${narrative.name}:`, error);
      }
    }

    // -----------------------------------------------------------------------
    // P3-15: Post-Refresh P3 Execution Loop (additive — non-blocking)
    // -----------------------------------------------------------------------
    await runP3PostRefreshStep({
      runP3ExecutionLoop: async () =>
        (await import("@/lib/p3/execution-loop")).runP3ExecutionLoop(),
    });

    // -----------------------------------------------------------------------
    // P5-11: Post-Refresh Decision Pipeline (additive — non-blocking)
    // -----------------------------------------------------------------------
    try {
      const { P5RuntimeAdapter } = await import("@/lib/p5/integration");
      const { pgDecisionProducer } = await import("@/lib/p5/producer/production");
      const { getP4DecisionSupport } = await import("@/lib/p4/service");

      await runP5PostRefreshStep({
        activeNarratives,
        getP4DecisionSupport,
        p5Adapter: new P5RuntimeAdapter(pgDecisionProducer),
      });
    } catch (error) {
      // P5 pipeline failure must never break refresh
      console.error("[P5] Post-refresh pipeline initialization failed (non-blocking):", error);
    }

    // Update global source status (coinId IS NULL for dashboard display)
    // NOTE: Only global refresh updates global source status
    // Coin/narrative refresh do NOT overwrite global status to avoid confusion
    const sourceStatusRows = buildGlobalSourceStatusRows({
      activeCoins,
      coinsProcessed,
      derivativeCoverage,
    });

    // UPSERT theo partial unique index (source WHERE coin_id IS NULL) — thay
    // cho delete-then-insert vốn tạo dòng trùng khi hai lượt chạy song song.
    for (const row of sourceStatusRows) {
      await db
        .insert(sourceStatus)
        .values({ coinId: null, ...row })
        .onConflictDoUpdate({
          target: [sourceStatus.source],
          targetWhere: sql`${sourceStatus.coinId} IS NULL`,
          set: {
            status: row.status,
            lastAttempt: row.lastAttempt,
            lastSuccess: row.lastSuccess,
            recordsCollected: row.recordsCollected,
            errorMessage: row.errorMessage,
          },
        });
    }

    // Create normalized morning snapshot (P1C)
    try {
      const coinHealthRows = await db
        .select({
          coinId: healthScores.coinId,
          healthScore: healthScores.healthScore,
          scoreChange: healthScores.scoreChange,
          signal: recommendations.signal,
          confidence: healthScores.confidenceScore,
        })
        .from(healthScores)
        .leftJoin(recommendations, and(
          eq(recommendations.coinId, healthScores.coinId),
          eq(recommendations.date, healthScores.date)
        ))
        .where(eq(healthScores.date, today));

      const coinScores = coinHealthRows.map(r => ({
        coinId: r.coinId,
        healthScore: r.healthScore ?? null,
        scoreChange: r.scoreChange ?? null,
        signal: r.signal ?? null,
          confidence: r.confidence ?? null,
      }));

      const narrativeRows = await db
        .select({
          narrativeId: narrativeHealth.narrativeId,
          healthScore: narrativeHealth.healthScore,
          scoreChange: narrativeHealth.scoreChange,
          coinCount: narrativeHealth.coinCount,
          topCoinId: narrativeHealth.topCoinId,
          weakestCoinId: narrativeHealth.weakestCoinId,
          weightingMethod: narrativeHealth.weightingMethod,
        })
        .from(narrativeHealth)
        .where(eq(narrativeHealth.date, today));

      const narrativeScores = narrativeRows.map(r => ({
        narrativeId: r.narrativeId,
        healthScore: r.healthScore ?? null,
        scoreChange: r.scoreChange ?? null,
        coinCount: r.coinCount ?? null,
        topCoinId: r.topCoinId ?? null,
        weakestCoinId: r.weakestCoinId ?? null,
        weightingMethod: r.weightingMethod ?? null,
      }));

      await snapshotService.createDailySnapshot(today, coinScores, narrativeScores, activeVersion.id);

      console.log(`Morning snapshot created for ${today}`);
    } catch (snapshotError) {
      console.error("Error creating morning snapshot:", snapshotError);
      // Don't fail the refresh if snapshot creation fails
    }

    // P6 Intelligence Snapshot generation (PD-03B-09: synchronous)
    // IS-25: coin snapshots first, then narratives
    let snapshotRun: SnapshotRunResult | null = null;
    let snapshotRunError: string | null = null;
    try {
      // Collect coin feature data from the features table
      const todayFeatures = await db
        .select({
          coinId: features.coinId,
          id: features.id,
          trendScore: features.trendScore,
          volumeScore: features.volumeScore,
          momentumScore: features.momentumScore,
          derivativeScore: features.derivativeScore,
          confidenceScore: features.confidenceScore,
          dataCompleteness: features.dataCompleteness,
          versionId: features.versionId,
          calculatedAt: features.calculatedAt,
        })
        .from(features)
        .where(eq(features.date, today));

      // Build CoinSnapshotInput[] from persisted feature records
      const coinSnapshotInputs = buildCoinSnapshotInputs(todayFeatures, SNAPSHOT_V1_VERSION);

      // Build NarrativeMembershipData from live coin_narratives (PD-03B-14)
      const activeNarrativesForSnapshot = await db
        .select()
        .from(narratives)
        .where(eq(narratives.isActive, true));

      const narrativeMemberships: NarrativeMembershipData[] = [];
      for (const narrative of activeNarrativesForSnapshot) {
        const members = await db
          .select({ coinId: coinNarratives.coinId, symbol: coins.symbol })
          .from(coinNarratives)
          .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
          .where(and(
            eq(coinNarratives.narrativeId, narrative.id),
            eq(coins.isActive, true)
          ));

        narrativeMemberships.push({
          entityId: narrative.id,
          narrativeName: narrative.name,
          members: members.map((m) => ({ coin_id: m.coinId, coin_symbol: m.symbol })),
        });
      }

      // IS-25: runSnapshotGeneration processes coins first, then narratives
      const snapshotResult = await runSnapshotGeneration(
        new Date(),
        SNAPSHOT_V1_VERSION,
        coinSnapshotInputs,
        narrativeMemberships
      );
      snapshotRun = snapshotResult;

      console.log(
        "P6 snapshot: coins=" + snapshotResult.coinSnapshotsPersisted + "/" + snapshotResult.coinSnapshotsGenerated +
        " narratives=" + snapshotResult.narrativeSnapshotsPersisted + "/" + snapshotResult.narrativeSnapshotsGenerated +
        (snapshotResult.coinSnapshotPersistenceFailed > 0 || snapshotResult.narrativeSnapshotPersistenceFailed > 0
          ? " (failures: coin=" + snapshotResult.coinSnapshotPersistenceFailed + " narrative=" + snapshotResult.narrativeSnapshotPersistenceFailed + ")"
          : "")
      );
    } catch (snapshotError) {
      // IS-24: persistence failure is infrastructure failure, never quality state
      // PD-E2: never block refresh on snapshot failure
      snapshotRunError = snapshotError instanceof Error ? snapshotError.message : String(snapshotError);
      console.error("Error generating P6 snapshots:", snapshotError);
    }

    // P6-07: Wire P6-04 → P6-05 → P6-06 after P6-03 snapshot (PD-07A-01)
    // PD-E2: never block refresh on P6-04/05/06 failure
    // NH-04D.1: pass the exact snapshot IDs persisted by P6-03 (no clock boundary).
    let p6Downstream: P6DownstreamCompletionDetails;
    if (!snapshotRun) {
      // P6-03 was invoked but did not complete (exception). There is no active skip branch.
      p6Downstream = {
        status: "FAILED",
        error: snapshotRunError ?? "P6 snapshot generation did not complete",
        failureCount: 1,
      };
      console.error("P6 snapshot generation failed; downstream has no snapshot IDs:", p6Downstream.error);
    } else {
      // P6-03 persistence failures mean some snapshots never reached P6-04/05/06.
      const snapshotFailureCount =
        snapshotRun.coinSnapshotPersistenceFailed + snapshotRun.narrativeSnapshotPersistenceFailed;
      const snapshotFailures: P6DownstreamErrorSummary[] =
        snapshotFailureCount > 0
          ? [
              {
                entityType: "pipeline",
                entityId: null,
                stage: "SNAPSHOT_PERSIST",
                message: `P6-03 snapshot persistence failed: coin=${snapshotRun.coinSnapshotPersistenceFailed} narrative=${snapshotRun.narrativeSnapshotPersistenceFailed}`,
              },
            ]
          : [];
      try {
        const { runP6DownstreamPipeline } = await import("@/lib/p6/presentation/pipeline");
        const pipelineResult = await runP6DownstreamPipeline({
          snapshotIds: snapshotRun.persistedSnapshotIds,
        });
        const failureCount = pipelineResult.failureCount + snapshotFailureCount;
        const failures = [...snapshotFailures, ...pipelineResult.failures].slice(0, 20);
        // OK only when every entity/stage completed. PARTIAL when PD-E2 kept
        // going after a failure. FAILED when nothing downstream could complete.
        let status: P6DownstreamCompletionDetails["status"];
        if (pipelineResult.status === "FAILED") {
          status = "FAILED";
        } else if (pipelineResult.status === "PARTIAL" || snapshotFailureCount > 0) {
          status = snapshotRun.persistedSnapshotIds.length === 0 ? "FAILED" : "PARTIAL";
        } else {
          status = "OK";
        }
        p6Downstream = {
          status,
          regimeCount: pipelineResult.regimeCount,
          warningCount: pipelineResult.warningCount,
          summaryCount: pipelineResult.summaryCount,
          entityCount: pipelineResult.entityCount,
          succeededEntityCount: pipelineResult.succeededEntityCount,
          failedEntityCount: pipelineResult.failedEntityCount,
          failureCount,
          ...(failures.length > 0 ? { failures } : {}),
        };
        if (status === "OK") {
          console.log(
            `P6 downstream pipeline: status=OK regime=${pipelineResult.regimeCount} warnings=${pipelineResult.warningCount} summaries=${pipelineResult.summaryCount} entities=${pipelineResult.succeededEntityCount}/${pipelineResult.entityCount}`
          );
        } else {
          console.error(
            `P6 downstream pipeline: status=${status} entities=${pipelineResult.succeededEntityCount}/${pipelineResult.entityCount} failedEntities=${pipelineResult.failedEntityCount} failures=${failureCount}`,
            failures
          );
        }
      } catch (pipelineError) {
        p6Downstream = {
          status: "FAILED",
          error: pipelineError instanceof Error ? pipelineError.message : String(pipelineError),
          failureCount: 1 + snapshotFailureCount,
          ...(snapshotFailures.length > 0 ? { failures: snapshotFailures } : {}),
        };
        console.error("P6 downstream pipeline error (non-blocking):", pipelineError);
      }
    }

    // NH-04D.1: mark COMPLETED only after P6 snapshot + downstream so
    // completed_at and duration reflect the full refresh work.
    const duration = Math.round((Date.now() - startTime) / 1000);
    await db
      .update(schedulerLogs)
      .set({
        // Chạy xong pipeline là COMPLETED; lỗi từng coin nằm ở details.errors
        // để heartbeat/ops không báo stalled giả khi có lỗi lẻ.
        status: "COMPLETED",
        completedAt: new Date(),
        duration,
        recordsProcessed: coinsProcessed,
        details: buildRefreshCompletionDetails({
          errors,
          businessDate: today,
          derivativeCoverage,
          p6Downstream,
        }),
      })
      .where(eq(schedulerLogs.id, logEntry.id));

    // Binance Square content pipeline (non-blocking side effect)
    // Fires after refresh completes; failures do NOT affect refresh status.
    // DATA-QUALITY GATE: nguồn derivative chết hoàn toàn (0/N coin có OI) thì
    // mọi health score đều đang dựa trên fallback 50 — bỏ lượt đăng này.
    // ENV-GUARD-01 (publish): refresh ở dev (APP_ENV=development, DB loopback)
    // được phép ghi DB nhưng KHÔNG được đăng bài thật. Chỉ production thật
    // (host allowlist) mới đi tiếp — trước đây thiếu lớp này nên dev refresh
    // với key Square trong .env vẫn đăng công khai.
    const publishGuard = evaluateRequestGuard(request, "publish");

    if (shouldSkipPublishing(derivativeCoverage)) {
      console.warn(
        `[DATA-QUALITY] Bỏ qua Square pipeline cho ${today}: ${buildDerivativeDegradedMessage(derivativeCoverage)}`
      );
    } else if (!publishGuard.allowed) {
      console.warn(
        `[ENV-GUARD] Bỏ qua Square pipeline (${publishGuard.code ?? "READ_ONLY"}) host=${publishGuard.hostname ?? "-"}`
      );
    } else {
      try {
        const { runSquarePipeline } = await import("@/lib/square/production");
        const squareResult = await runSquarePipeline();
        console.log(
          `Square pipeline: evaluated=${squareResult.evaluated} opportunities=${squareResult.opportunities} published=${squareResult.published} suppressed=${squareResult.suppressed}`
        );
        if (squareResult.errors.length > 0) {
          console.warn("Square pipeline errors:", squareResult.errors);
        }
      } catch (squareError) {
        // Square pipeline failure must not break the refresh
        console.error("Square pipeline error (non-blocking):", squareError);
      }
    }

    // -----------------------------------------------------------------------
    // ALERT-01: Post-refresh alert evaluation (additive — non-blocking)
    // -----------------------------------------------------------------------
    // Scores for today are fresh at this point — evaluate all active alert
    // rules against them, record fires to alert_history, and dispatch to any
    // configured delivery channels. Failure never breaks the refresh.
    try {
      const { evaluateAlertRules } = await import("@/lib/services/alert-evaluator.service");
      const alertSummary = await evaluateAlertRules();
      console.log(
        `[ALERT] Post-refresh evaluation: rules=${alertSummary.rulesEvaluated} coins=${alertSummary.coinsChecked} fired=${alertSummary.alertsFired} dispatched=${alertSummary.alertsDispatched} errors=${alertSummary.errors.length}`
      );
    } catch (alertError) {
      console.error("Alert evaluation error (non-blocking):", alertError);
    }

    // -----------------------------------------------------------------------
    // BT-06: Auto-settle backtest (non-blocking)
    // -----------------------------------------------------------------------
    // Chốt pick PENDING đã đóng cửa sổ horizon (mặc định 14d) NGAY sau khi
    // data mới về — tab Backtest không còn phụ thuộc bấm nút tay. Idempotent:
    // chỉ đụng pick PENDING, kết quả đã chốt bất biến. Lỗi không phá refresh.
    let settleErrors = 0;
    try {
      const { runBacktestSettlement, DEFAULT_HORIZON } = await import(
        "@/lib/backtest/settlement"
      );
      const bt = await runBacktestSettlement({ horizon: DEFAULT_HORIZON });
      if (!bt.dryRun) settleErrors = bt.errors;
      console.log(
        bt.dryRun
          ? "[BT-AUTO] unexpected dry-run result"
          : `[BT-AUTO] horizon=${bt.horizon} evaluated=${bt.evaluated} expired=${bt.expired} skipped=${bt.skipped} stillOpen=${bt.stillOpen} noData=${bt.noData} errors=${bt.errors}`
      );
    } catch (btError) {
      // Lần chốt ném lỗi = một lần chạy hỏng — báo như run có errors.
      settleErrors = 1;
      console.error("Backtest auto-settle error (non-blocking):", btError);
    }

    // -----------------------------------------------------------------------
    // SNAPSHOT-02: chốt bản chụp track record + báo ngày đã đóng còn thiếu
    // -----------------------------------------------------------------------
    // Settlement lỗi chỉ chặn bước CHỐT; bước gap vẫn chạy để ngày thiếu được
    // nói ra ngay trong lượt refresh hỏng (xem `refresh-snapshot.ts`). Không
    // còn chốt bù: số hiện tại không phải số của ngày cũ.
    try {
      const { runRefreshSnapshotStep } = await import("@/lib/backtest/refresh-snapshot");
      await runRefreshSnapshotStep({ settleErrors });
    } catch (snapshotStepError) {
      console.error("Snapshot step error (non-blocking):", snapshotStepError);
    }

    // -----------------------------------------------------------------------
    // BT-08: Daily backtest digest (non-blocking)
    // -----------------------------------------------------------------------
    // Một tin nhắn/ngày qua kênh alert sẵn có (Telegram/Webhook/Resend):
    // "hôm nay chốt N · win rate 7d X% · còn M PENDING". Guard trong app_settings
    // nên refresh nhiều lần trong ngày không gửi trùng. Lỗi không phá refresh.
    try {
      const { maybeSendBacktestDigest } = await import("@/lib/backtest/digest");
      const digest = await maybeSendBacktestDigest();
      if (digest.sent) {
        console.log(`[BT-DIGEST] sent via ${digest.channels} channel(s)`);
      }
    } catch (digestError) {
      console.error("Backtest digest error (non-blocking):", digestError);
    }

    // -----------------------------------------------------------------------
    // A2: Daily Intelligence Brief (non-blocking)
    // -----------------------------------------------------------------------
    // Một bản tin/ngày qua kênh alert sẵn có: narrative đổi điểm nhiều nhất,
    // catalyst 7 ngày tới, cửa sổ P3. Guard app_settings chống gửi trùng.
    try {
      const { maybeSendDailyBrief } = await import("@/lib/brief/daily-brief");
      const brief = await maybeSendDailyBrief();
      if (brief.sent) {
        console.log(`[DAILY-BRIEF] sent via ${brief.channels} channel(s)`);
      }
    } catch (briefError) {
      console.error("Daily brief error (non-blocking):", briefError);
    }

    // -----------------------------------------------------------------------
    // BT-HEALTH: cảnh báo chủ động khi settlement chết âm thầm (non-blocking)
    // -----------------------------------------------------------------------
    // Banner /track-record chỉ thấy khi mở web. Kiểm tra ngay sau khi chốt:
    // chốt cuối quá ngưỡng, run vừa rồi có lỗi, hoặc pick sẵn sàng chốt treo
    // nhiều ngày — gửi qua kênh alert sẵn có (Telegram/webhook/email), dedupe
    // theo loại issue + cooldown. Lỗi ở đây không phá refresh.
    try {
      const { runBacktestHealthCheck } = await import("@/lib/backtest/health");
      const health = await runBacktestHealthCheck({ errors: settleErrors });
      if (health.issues.length > 0) {
        console.log(
          `[BT-HEALTH] issues=${health.issues.map((issue) => issue.kind).join(",")} alerted=${health.alerted}`
        );
      }
    } catch (healthError) {
      console.error("Backtest health check error (non-blocking):", healthError);
    }

    // -----------------------------------------------------------------------
    // OPS-HEALTH: cảnh báo thiếu ngày dữ liệu + artifact P3 cũ (non-blocking)
    // -----------------------------------------------------------------------
    try {
      const { runDataHealthChecks } = await import("@/lib/ops/data-health");
      const opsHealth = await runDataHealthChecks();
      if (
        opsHealth.gap.missingNarrativeHealth.length > 0 ||
        opsHealth.gap.missingFeatures.length > 0 ||
        opsHealth.p3Stale.stale
      ) {
        console.log(
          `[OPS-HEALTH] gapNH=${opsHealth.gap.missingNarrativeHealth.join(",") || "-"} gapFeatures=${opsHealth.gap.missingFeatures.join(",") || "-"} p3Stale=${opsHealth.p3Stale.stale} alerted=${opsHealth.gap.alerted + opsHealth.p3Stale.alerted}`
        );
      }
    } catch (opsHealthError) {
      console.error("Data health check error (non-blocking):", opsHealthError);
    }

    return NextResponse.json({
      success: true,
      data: {
        message: `Refresh completed`,
        coinsProcessed,
        duration: `${duration}s`,
        dataQuality: summarizeCoverage(derivativeCoverage),
        errors: errors.length > 0 ? errors : undefined,
      },
    });
  } catch (error) {
    console.error("Refresh error:", error);

    // Update scheduler log with error
    await db
      .update(schedulerLogs)
      .set({
        status: "FAILED",
        completedAt: new Date(),
        errorMessage: error instanceof Error ? error.message : "Unknown error",
      })
      .where(eq(schedulerLogs.id, logEntry.id));

    return NextResponse.json(
      { success: false, error: "Failed to refresh data" },
      { status: 500 }
    );
  }
}
