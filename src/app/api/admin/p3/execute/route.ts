import { NextRequest } from "next/server";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import {
  authorizeSchedulerRequest,
  schedulerUnauthorized,
  SCHEDULER_CATALYST_TOKEN_VAR,
} from "@/lib/env/scheduler-token";
import { handleP3ExecuteRequest } from "@/lib/p3/execute-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/admin/p3/execute — thao tác tay từ /admin (admin session, middleware
 * chặn /api/admin/*). Scheduler định kỳ gọi đường riêng
 * /api/scheduler/p3/execute (token, route Node tự kiểm).
 */
export async function POST(request: NextRequest) {
  // ENV-GUARD-01: P3 loop ghi DB production — local mặc định read-only.
  const blocked = runtimeGuardResponse(request, "scheduler");
  if (blocked) return blocked;

  const auth = await authorizeSchedulerRequest(request, SCHEDULER_CATALYST_TOKEN_VAR);
  if (!auth.ok) {
    return schedulerUnauthorized(auth);
  }

  return handleP3ExecuteRequest(request);
}
