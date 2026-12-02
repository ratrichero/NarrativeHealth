import { NextRequest, NextResponse } from "next/server";
import { eventRiskService } from "@/lib/services/event-risk.service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const coinId = request.nextUrl.searchParams.get("coinId");
    const narrativeId = request.nextUrl.searchParams.get("narrativeId");
    const status = (request.nextUrl.searchParams.get("status") as "all" | "active" | "expired" | null) || "active";
    const q = request.nextUrl.searchParams.get("q") || undefined;
    const riskLevel = request.nextUrl.searchParams.get("riskLevel") || undefined;
    const eventType = request.nextUrl.searchParams.get("eventType") || undefined;
    const limitRaw = Number(request.nextUrl.searchParams.get("limit"));
    const offsetRaw = Number(request.nextUrl.searchParams.get("offset"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100;
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.floor(offsetRaw) : 0;

    const coinIdNum = coinId ? parseInt(coinId) : undefined;
    const narrativeIdNum = narrativeId ? parseInt(narrativeId) : undefined;

    const result = await eventRiskService.getEvents({
      coinId: coinIdNum,
      narrativeId: narrativeIdNum,
      status,
      riskLevel,
      eventType,
      q,
      limit,
      offset,
    });

    return NextResponse.json(
      { success: true, data: result.items },
      { headers: { "X-Total-Count": String(result.total) } }
    );
  } catch (error) {
    console.error("[GET /api/events]", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch events" },
      { status: 500 }
    );
  }
}
