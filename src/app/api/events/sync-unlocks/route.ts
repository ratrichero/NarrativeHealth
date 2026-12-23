import { NextRequest, NextResponse } from "next/server";
import { syncTokenUnlocks } from "@/lib/collectors/unlocks";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import {
  authorizeSchedulerRequest,
  schedulerUnauthorized,
  SCHEDULER_CATALYST_TOKEN_VAR,
} from "@/lib/env/scheduler-token";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// ALERT-06-SCHED — POST /api/events/sync-unlocks (SCHEDULER ONLY)
//
// FastAPI APScheduler gọi endpoint này mỗi ngày để chạy collector unlock
// (Apify → UNLOCK_DATA_URL → no-op) ghi vào event_risks. Trước đây collector chỉ
// chạy khi admin bấm nút "Sync unlocks" nên dữ liệu cũ trôi hết và catalyst
// đọc ra 0 fact.
//
// Auth giống /api/catalyst/sync: chỉ localhost gọi, header X-Scheduler-Token
// khớp SCHEDULER_CATALYST_TOKEN (hoặc admin session / APP_ENV=development).
// Không có config provider → collector no-op an toàn, trả 200 configured=false.

export async function POST(request: NextRequest) {
  // ENV-GUARD-01: job scheduler ghi DB production — local mặc định read-only.
  const blocked = runtimeGuardResponse(request, "scheduler");
  if (blocked) return blocked;

  const auth = await authorizeSchedulerRequest(request, SCHEDULER_CATALYST_TOKEN_VAR);
  if (!auth.ok) {
    console.warn(
      "[UNLOCK-SYNC] POST /api/events/sync-unlocks rejected: missing/invalid scheduler credentials"
    );
    return schedulerUnauthorized(auth);
  }

  try {
    const summary = await syncTokenUnlocks();
    console.log(
      `[UNLOCK-SYNC] configured=${summary.configured} fetched=${summary.fetched} matched=${summary.matched} upserted=${summary.upserted} errors=${summary.errors.length}`
    );
    return NextResponse.json({ success: true, data: summary });
  } catch (error) {
    console.error("[UNLOCK-SYNC] POST /api/events/sync-unlocks", error);
    return NextResponse.json(
      { success: false, error: "Failed to sync token unlocks." },
      { status: 500 }
    );
  }
}
