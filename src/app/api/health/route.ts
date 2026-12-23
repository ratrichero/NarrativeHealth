import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import {
  dispatchSchedulerStallAlert,
  readSchedulerHeartbeatStatus,
} from "@/lib/ops/scheduler-heartbeat";
import type { SchedulerHeartbeatStatus } from "@/lib/ops/heartbeat";
import {
  readRadarAlertOutboxStatus,
  type RadarOutboxStatus,
} from "@/lib/market/alert-outbox";
import {
  readRadarAlertStats,
  type RadarAlertStats,
} from "@/lib/market/alert-stats";
import { readRadarTelegramTargetsEnvStatus } from "@/lib/settings/radar-telegram-targets";
import { readRadarRuntimeConfig } from "@/lib/settings/radar-config";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — probe cho uptime monitor.
 *
 * Public chỉ nhận `{ ok }` (DB sống hay không). Chi tiết vận hành (scheduler,
 * outbox, thống kê alert, cấu hình Radar) chỉ trả khi có token scheduler hợp
 * lệ — tránh lộ trạng thái nội bộ qua IP công khai và tránh mỗi lần ping công
 * khai lại chạy nhiều truy vấn DB nặng.
 */
function tokensMatch(expected: string, got: string | null): boolean {
  if (!got) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(got, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function canReadDetails(request: NextRequest): boolean {
  const got = request.headers.get("x-scheduler-token");
  for (const tokenVar of [
    "SCHEDULER_REFRESH_TOKEN",
    "SCHEDULER_CATALYST_TOKEN",
    "SCHEDULER_MOVERS_TOKEN",
  ]) {
    const expected = process.env[tokenVar]?.trim();
    if (expected && tokensMatch(expected, got)) return true;
  }
  return false;
}

export async function GET(request: NextRequest) {
  try {
    await db.execute(sql`select 1`);
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  if (!canReadDetails(request)) {
    return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  }

  let scheduler: (SchedulerHeartbeatStatus & { checked: true }) | { checked: false } = {
    checked: false,
  };
  try {
    const status = await readSchedulerHeartbeatStatus();
    scheduler = { ...status, checked: true };
    if (status.stalled) {
      // Không chặn health check: webhook có thể chậm tới 8s.
      void dispatchSchedulerStallAlert(status).catch((error) => {
        console.warn(
          "[OPS-HEARTBEAT] dispatch failed:",
          error instanceof Error ? error.message : String(error)
        );
      });
    }
  } catch (error) {
    console.warn(
      "[OPS-HEARTBEAT] không đọc được trạng thái scheduler:",
      error instanceof Error ? error.message : String(error)
    );
  }

  // RADAR-TG P2: outbox alert radar — pending/failed/cap hôm nay để vận hành
  // thấy alert có bị kẹt hay không. Bảng chưa migrate → checked:false.
  let radar:
    | (RadarOutboxStatus & { stats: RadarAlertStats | null })
    | { checked: false } = { checked: false };
  try {
    const outbox = await readRadarAlertOutboxStatus();
    let stats: RadarAlertStats | null = null;
    try {
      stats = await readRadarAlertStats(7);
    } catch (error) {
      console.warn(
        "[RADAR-ALERT-METRICS] không đọc được thống kê alert:",
        error instanceof Error ? error.message : String(error)
      );
    }
    radar = { ...outbox, stats };
  } catch (error) {
    console.warn(
      "[RADAR-OUTBOX] không đọc được trạng thái outbox:",
      error instanceof Error ? error.message : String(error)
    );
  }

  // Trạng thái env target Telegram Radar: chỉ phản ánh env fallback, dùng để
  // phát hiện cấu hình thiếu/sai mà không cần đọc log hay lộ chatId.
  const radarTelegramTargets = readRadarTelegramTargetsEnvStatus();

  // Nguồn cấu hình Radar thực tế (DB > env > default). Field này giúp phân
  // biệt env fallback với giá trị Admin đã ghi đè trong app_settings, đặc biệt
  // khi telegramTargets trong DB ghi đè RADAR_TELEGRAM_TARGETS.
  let radarConfig:
    | {
        checked: true;
        source: "db" | "env";
        updatedAt: string | null;
        overriddenFields: string[];
        telegramTargets: { source: "db" | "env"; count: number };
      }
    | { checked: false } = { checked: false };
  try {
    const snapshot = await readRadarRuntimeConfig();
    radarConfig = {
      checked: true,
      source: snapshot.applied.length > 0 ? "db" : "env",
      updatedAt: snapshot.updatedAt,
      overriddenFields: snapshot.applied.map(String),
      telegramTargets: {
        source: snapshot.applied.includes("telegramTargets") ? "db" : "env",
        count: snapshot.config.telegramTargets.length,
      },
    };
  } catch (error) {
    console.warn(
      "[RADAR-CONFIG] không đọc được nguồn cấu hình Radar:",
      error instanceof Error ? error.message : String(error)
    );
  }

  return NextResponse.json(
    { ok: true, scheduler, radar, radarTelegramTargets, radarConfig },
    { headers: { "cache-control": "no-store" } }
  );
}
