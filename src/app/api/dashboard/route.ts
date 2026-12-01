import { NextResponse } from "next/server";
import { getDashboardDataCached } from "@/lib/dashboard/get-dashboard-data";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(
      { success: true, data: await getDashboardDataCached() },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("Dashboard API error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch dashboard data" },
      { status: 500 }
    );
  }
}
