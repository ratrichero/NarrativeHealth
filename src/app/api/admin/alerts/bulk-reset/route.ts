import { NextRequest, NextResponse } from "next/server";
import { alertService } from "@/lib/services/alert.service";
import { actorFromRequest } from "@/lib/auth/guard";
import { recordAdminAudit } from "@/lib/admin/audit";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const acknowledgedBy = await actorFromRequest(request);

    const ids = Array.isArray(body?.ids)
      ? body.ids.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0)
      : null;

    if (ids && ids.length > 100) {
      return NextResponse.json(
        { success: false, error: "Too many ids (max 100)" },
        { status: 400 }
      );
    }

    const processed = ids
      ? await alertService.acknowledgeAlerts(ids, acknowledgedBy)
      : await alertService.acknowledgeAllUnacknowledged(acknowledgedBy);

    await recordAdminAudit(request, {
      action: "bulk_acknowledge",
      entityType: "alert_history",
      entityId: null,
      actor: acknowledgedBy,
      detail: { scope: ids ? "selected" : "all", ids, processed },
    });

    return NextResponse.json({
      success: true,
      data: { processed, acknowledgedBy },
    });
  } catch (error) {
    console.error("[POST /api/admin/alerts/bulk-reset]", error);
    return NextResponse.json(
      { success: false, error: "Failed to bulk reset alerts" },
      { status: 500 }
    );
  }
}
