import { NextResponse } from "next/server";
import { readPredictionQuality } from "@/lib/market/prediction-quality-read";

export const dynamic = "force-dynamic";

// NH-03A — GET /api/admin/radar/prediction-quality
//
// Chất lượng dữ liệu prediction (snapshot, coverage theo horizon, trạng thái
// outcome, latency, gap, episode sensitivity). Chỉ đọc. Middleware AUTH-01 chặn
// /api/admin/* bằng admin session, fail-closed; route không có cơ chế bỏ qua.
export async function GET(request: Request) {
  const days = new URL(request.url).searchParams.get("days") ?? undefined;
  try {
    return NextResponse.json({ success: true, data: await readPredictionQuality({ days }) });
  } catch (error) {
    console.warn(
      "[PREDICTION-QUALITY] Không đọc được prediction quality:",
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { success: false, error: "Không đọc được prediction quality." },
      { status: 500 }
    );
  }
}
