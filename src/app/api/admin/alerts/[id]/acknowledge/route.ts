import { NextRequest, NextResponse } from "next/server";
import { alertService } from "@/lib/services/alert.service";
import { actorFromRequest } from "@/lib/auth/guard";
import { recordAdminAudit } from "@/lib/admin/audit";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const historyId = parseInt(id);
    await request.json().catch(() => ({}));
    const acknowledgedBy = await actorFromRequest(request);

    await alertService.acknowledgeAlert(historyId, acknowledgedBy);

    await recordAdminAudit(request, {
      action: "acknowledge",
      entityType: "alert_history",
      entityId: Number.isFinite(historyId) ? historyId : null,
      actor: acknowledgedBy,
    });

    return NextResponse.json({ success: true, data: { acknowledged: true } });
  } catch (error) {
    console.error("[POST /api/admin/alerts/[id]/acknowledge]", error);
    return NextResponse.json(
      { success: false, error: "Failed to acknowledge alert" },
      { status: 500 }
    );
  }
}
