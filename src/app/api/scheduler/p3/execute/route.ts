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
 * POST /api/scheduler/p3/execute — đường FastAPI gọi theo nhịp 48h.
 *
 * Nằm ngoài /api/admin/* để middleware không kiểm admin cookie, và token được
 * kiểm trong route Node (đọc process.env lúc chạy, không bị inline lúc build
 * như middleware Edge).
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
