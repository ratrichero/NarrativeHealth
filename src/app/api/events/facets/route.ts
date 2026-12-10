import { NextResponse } from "next/server";
import { db } from "@/db";
import { eventRisks } from "@/db/schema";
import { isNotNull } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await db
      .selectDistinct({ eventType: eventRisks.eventType })
      .from(eventRisks)
      .where(isNotNull(eventRisks.eventType))
      .orderBy(eventRisks.eventType);
    return NextResponse.json(
      { success: true, data: rows.map((row) => row.eventType).filter(Boolean) },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/events/facets]", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch event facets" },
      { status: 500 }
    );
  }
}
