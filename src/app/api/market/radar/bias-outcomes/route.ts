import { NextRequest, NextResponse } from "next/server";
import { recordBiasOutcomes } from "@/lib/market/bias-log";
import {
  pruneClusterAlertData,
  recordClusterAlertOutcomes,
} from "@/lib/market/cluster-alert-outcome";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import {
  authorizeSchedulerRequest,
  schedulerUnauthorized,
  SCHEDULER_CATALYST_TOKEN_VAR,
} from "@/lib/env/scheduler-token";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// RADAR-BIAS-LOG — POST /api/market/radar/bias-outcomes (SCHEDULER ONLY)
//
// Job riêng, tách khỏi cohort: tính outcome 1h/4h/24h/3d/7d cho các row của
// `radar_bias_log` đã đủ tuổi. Mỗi row chỉ được fetch klines khi có horizon tới
// hạn mà `radar_bias_outcome` chưa có dòng, nên chạy 10 phút/lần không lặp tải
// vô ích. Insert idempotent theo (log_id, horizon) → nhiều instance cùng gọi
// không nhân bản dữ liệu (chỉ tốn thêm request Binance).
//
// Auth giống /api/market/radar/cohort và /api/refresh: X-Scheduler-Token khớp
// SCHEDULER_CATALYST_TOKEN, hoặc admin session, hoặc APP_ENV=development.
// Chưa set token → 401 (fail-closed); guard không đủ vì nó tin header Host.

export async function POST(request: NextRequest) {
  // ENV-GUARD-01: job scheduler ghi DB production — local mặc định read-only.
  const blocked = runtimeGuardResponse(request, "scheduler");
  if (blocked) return blocked;

  const auth = await authorizeSchedulerRequest(request, SCHEDULER_CATALYST_TOKEN_VAR);
  if (!auth.ok) {
    console.warn("[RADAR-BIAS-LOG] rejected: missing/invalid scheduler credentials");
    return schedulerUnauthorized(auth);
  }

  try {
    const data = await recordBiasOutcomes();
    // RADAR-CLUSTER-OUTCOME: cùng job, tính outcome thật cho alert cụm.
    // Lỗi bảng cụm chưa migrate không được làm hỏng outcome bias.
    const clusterOutcomes = await recordClusterAlertOutcomes().catch((error) => {
      console.warn(
        "[RADAR-CLUSTER-OUTCOME] không tính được outcome cụm:",
        error instanceof Error ? error.message : error
      );
      return null;
    });
    // Dọn log/outcome cụm quá hạn (mặc định 90 ngày). Lỗi dọn không chặn job.
    const clusterPruned = await pruneClusterAlertData().catch((error) => {
      console.warn(
        "[RADAR-CLUSTER-OUTCOME] không dọn được dữ liệu cụm cũ:",
        error instanceof Error ? error.message : error
      );
      return 0;
    });
    console.log(
      `[RADAR-BIAS-LOG] outcomes candidates=${data.candidates} symbols=${data.symbols} ` +
        `computed=${data.computed} inserted=${data.inserted}` +
        (clusterOutcomes
          ? ` | cluster candidates=${clusterOutcomes.candidates} computed=${clusterOutcomes.computed} inserted=${clusterOutcomes.inserted}`
          : "") +
        ` | cluster pruned=${clusterPruned}`
    );
    return NextResponse.json({
      success: true,
      data: { ...data, clusterOutcomes, clusterPruned },
    });
  } catch (error) {
    console.error("[RADAR-BIAS-LOG] POST /api/market/radar/bias-outcomes", error);
    return NextResponse.json(
      { success: false, error: "Không tính được outcome bias radar." },
      { status: 500 }
    );
  }
}
