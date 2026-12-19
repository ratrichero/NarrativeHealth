import { NextResponse } from "next/server";
import { readRadarAlertStats } from "@/lib/market/alert-stats";
import { readAlertPrecision } from "@/lib/market/alert-precision";

export const dynamic = "force-dynamic";

// RADAR-ALERT-METRICS — GET /api/admin/radar/alert-stats
//
// Middleware AUTH-01 chặn /api/admin/* bằng admin session (fail-closed).
// Trả thống kê 7 ngày: sent/failed/suppressed/pending theo tier (URGENT/
// ACTIONABLE/WATCH) và p95 detection→delivery, đọc từ outbox + bias log sẵn có.
// Kèm `precision` (RADAR-ALERT-PRECISION): precision alert Telegram đã gửi trong
// 30 ngày, dedupe theo bias_log_id. Từ Giai đoạn 2, tier có cell reliable +
// belowCoinFlip bị khoá Telegram (suppressedTelegramTiers).
export async function GET() {
  try {
    const [data, precision] = await Promise.all([
      readRadarAlertStats(7),
      readAlertPrecision(30).catch((error) => {
        console.warn(
          "[RADAR-ALERT-PRECISION] không đọc được precision:",
          error instanceof Error ? error.message : error
        );
        return null;
      }),
    ]);
    return NextResponse.json({ success: true, data: { ...data, precision } });
  } catch (error) {
    console.error("[RADAR-ALERT-METRICS] GET /api/admin/radar/alert-stats", error);
    return NextResponse.json(
      { success: false, error: "Không đọc được thống kê alert radar." },
      { status: 500 }
    );
  }
}
