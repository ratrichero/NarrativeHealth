import { NextResponse } from "next/server";
import { readAccuracyConsistency } from "@/lib/market/accuracy-consistency-read";

export const dynamic = "force-dynamic";

// NH-03B — GET /api/admin/radar/accuracy-consistency
//
// Accuracy & consistency mô tả (directional theo horizon/bias/side/regime/engine,
// latency tách trạng thái, overdue pending, pseudo-replication cấu trúc). Chỉ đọc.
// Entry-aware là reference-only tới track record hiện có. Middleware AUTH-01 chặn
// /api/admin/* bằng admin session, fail-closed; route không có cơ chế bỏ qua.
export async function GET(request: Request) {
  const days = new URL(request.url).searchParams.get("days") ?? undefined;
  try {
    return NextResponse.json({ success: true, data: await readAccuracyConsistency({ days }) });
  } catch (error) {
    console.warn(
      "[ACCURACY-CONSISTENCY] Không đọc được accuracy consistency:",
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { success: false, error: "Không đọc được accuracy consistency." },
      { status: 500 }
    );
  }
}
