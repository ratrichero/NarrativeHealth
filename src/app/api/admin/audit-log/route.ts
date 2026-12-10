import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { adminAuditLog } from "@/db/schema";
import { desc, eq, and, ilike, or, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const limitRaw = Number(searchParams.get("limit"));
    const offsetRaw = Number(searchParams.get("offset"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 100;
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.floor(offsetRaw) : 0;
    const entityType = searchParams.get("entityType");
    const action = searchParams.get("action");
    const actor = searchParams.get("actor");
    const q = searchParams.get("q");

    const conditions = [];
    if (entityType) conditions.push(eq(adminAuditLog.entityType, entityType));
    if (action) conditions.push(eq(adminAuditLog.action, action));
    if (actor) conditions.push(ilike(adminAuditLog.actor, `%${actor}%`));
    if (q) {
      conditions.push(
        or(
          ilike(adminAuditLog.action, `%${q}%`),
          ilike(adminAuditLog.entityType, `%${q}%`),
          ilike(adminAuditLog.actor, `%${q}%`),
          ilike(adminAuditLog.requestId, `%${q}%`)
        )
      );
    }
    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)` })
      .from(adminAuditLog)
      .where(whereClause);

    const rows = await db
      .select()
      .from(adminAuditLog)
      .where(whereClause)
      .orderBy(desc(adminAuditLog.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json(
      { success: true, data: rows },
      { headers: { "X-Total-Count": String(total), "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/audit-log]", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch audit log" },
      { status: 500 }
    );
  }
}
