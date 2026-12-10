import { NextRequest, NextResponse } from "next/server";
import { alertService } from "@/lib/services/alert.service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Number(searchParams.get("limit") ?? 50);
    const offset = Number(searchParams.get("offset") ?? 0);
    const q = searchParams.get("q") ?? undefined;
    const result = await alertService.getRuleHistoryPage({ limit, offset, q });
    return NextResponse.json(
      { success: true, data: result.items },
      { headers: { "X-Total-Count": String(result.total), "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/alerts/history]", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch alert history" },
      { status: 500 }
    );
  }
}
