import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { narratives } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { authorizeCatalogWrite } from "@/lib/auth/guard";
import { recordAdminAudit } from "@/lib/admin/audit";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const blocked = await authorizeCatalogWrite(request);
  if (blocked) return blocked;

  try {
    const body = await request.json();
    const ids = Array.isArray(body?.ids) ? body.ids : [];
    if (ids.length === 0 || ids.length > 100 || !ids.every((id: any) => Number.isInteger(id) && id > 0)) {
      return NextResponse.json({ success: false, error: "ids must be a non-empty array of up to 100 positive integers" }, { status: 400 });
    }

    const uniqueIds = Array.from(new Set(ids as number[]));
    const result = await db
      .update(narratives)
      .set({ isActive: false, updatedAt: new Date() })
      .where(inArray(narratives.id, uniqueIds))
      .returning({ id: narratives.id });

    const succeeded = result.length;
    const failed = uniqueIds.length - succeeded;
    const errors = uniqueIds
      .filter((id) => !result.some((r) => r.id === id))
      .map((id) => ({ id, message: "not found" }));

    await recordAdminAudit(request, {
      action: "bulk_soft_delete",
      entityType: "narrative",
      entityId: null,
      detail: { ids: uniqueIds, succeeded, failed },
    });

    return NextResponse.json({
      success: true,
      data: { processed: uniqueIds.length, succeeded, failed, errors },
    });
  } catch (error) {
    console.error("[POST /api/admin/narratives/bulk-delete]", error);
    return NextResponse.json({ success: false, error: "Failed to bulk delete narratives" }, { status: 500 });
  }
}
