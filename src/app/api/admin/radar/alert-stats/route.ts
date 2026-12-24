import { NextResponse } from "next/server";
import {
  readRadarAlertDailyUsage,
  readRadarAlertStats,
  readRadarClusterAlertsByDay,
  readRadarClusterPriceFallback,
  readRadarClusterSuppressionReasons,
  readRecentRadarOutbox,
} from "@/lib/market/alert-stats";
import { readAlertPrecision } from "@/lib/market/alert-precision";
import { readClusterAutoTuneBlocked } from "@/lib/market/alerts";
import { readRadarRuntimeConfig } from "@/lib/settings/radar-config";

export const dynamic = "force-dynamic";

// RADAR-ALERT-METRICS — GET /api/admin/radar/alert-stats
//
// Middleware AUTH-01 chặn /api/admin/* bằng admin session (fail-closed).
// Trả thống kê 7 ngày: sent/failed/suppressed/pending theo tier (URGENT/
// ACTIONABLE/WATCH) và p95 detection→delivery, đọc từ outbox + bias log sẵn có.
// Kèm `precision` (RADAR-ALERT-PRECISION): precision alert Telegram đã gửi trong
// 30 ngày, dedupe theo bias_log_id. Từ Giai đoạn 2, tier có cell reliable +
// belowCoinFlip bị khoá Telegram (suppressedTelegramTiers).
// Kèm `dailyCap`, `usage` (mức dùng cap hôm nay theo kênh) và `recent` (50
// dòng outbox gần nhất với trạng thái + lý do) để Admin thấy alert bị chặn/lỗi.
export async function GET() {
  try {
    const [
      data,
      precision,
      config,
      usage,
      recent,
      clusterSuppressionReasons,
      clusterAlertsByDay,
      clusterPriceFallback,
      clusterAutoTuneBlocked,
    ] = await Promise.all([
      readRadarAlertStats(7),
      readAlertPrecision(30).catch((error) => {
        console.warn(
          "[RADAR-ALERT-PRECISION] không đọc được precision:",
          error instanceof Error ? error.message : error
        );
        return null;
      }),
      readRadarRuntimeConfig(),
      readRadarAlertDailyUsage().catch((error) => {
        console.warn(
          "[RADAR-ALERT-STATS] không đọc được mức dùng cap:",
          error instanceof Error ? error.message : error
        );
        return [];
      }),
      readRecentRadarOutbox(50).catch((error) => {
        console.warn(
          "[RADAR-ALERT-STATS] không đọc được outbox gần đây:",
          error instanceof Error ? error.message : error
        );
        return [];
      }),
      readRadarClusterSuppressionReasons(7).catch((error) => {
        console.warn(
          "[RADAR-ALERT-STATS] không đọc được lý do chặn cụm:",
          error instanceof Error ? error.message : error
        );
        return [];
      }),
      readRadarClusterAlertsByDay(7).catch((error) => {
        console.warn(
          "[RADAR-ALERT-STATS] không đọc được lịch sử cụm:",
          error instanceof Error ? error.message : error
        );
        return [];
      }),
      readRadarClusterPriceFallback(30).catch((error) => {
        console.warn(
          "[RADAR-ALERT-STATS] không đọc được tỷ lệ fallback giá cụm:",
          error instanceof Error ? error.message : error
        );
        return null;
      }),
      readClusterAutoTuneBlocked().catch(() => null),
    ]);
    return NextResponse.json({
      success: true,
      data: {
        ...data,
        precision,
        dailyCap: config.config.alertDailyCap,
        clusterDailyCap: config.config.alertClusterDailyCap,
        clusterHighDailyCap: config.config.alertClusterHighDailyCap,
        clusterLowDailyCap: config.config.alertClusterLowDailyCap,
        usage,
        recent,
        clusterSuppressionReasons,
        clusterAlertsByDay,
        clusterPriceFallback,
        clusterAutoTuneBlocked,
      },
    });
  } catch (error) {
    console.error("[RADAR-ALERT-METRICS] GET /api/admin/radar/alert-stats", error);
    return NextResponse.json(
      { success: false, error: "Không đọc được thống kê alert radar." },
      { status: 500 }
    );
  }
}
