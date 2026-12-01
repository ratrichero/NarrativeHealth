import { NextResponse } from "next/server";
import { isAdminRequest, unauthorizedResponse } from "@/lib/auth/admin-guard";
import { summarizeProductEvents } from "@/lib/events/product-events";

export const dynamic = "force-dynamic";

/**
 * ADR-0001 trigger report. `/api/admin/*` đã được middleware chặn bằng admin
 * session; không nhận tham số người dùng để tránh lộ dữ liệu chéo.
 */
export async function GET() {
  try {
    if (!(await isAdminRequest())) return unauthorizedResponse();
    const summary = await summarizeProductEvents(30);
    return NextResponse.json(
      { success: true, data: summary },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/product-events]", error);
    return NextResponse.json(
      { success: false, error: "Failed to summarize product events" },
      { status: 500 }
    );
  }
}
