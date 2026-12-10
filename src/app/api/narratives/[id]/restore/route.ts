import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { narratives } from "@/db/schema";
import { eq } from "drizzle-orm";
import { authorizeCatalogWrite } from "@/lib/auth/guard";
import { recordAdminAudit } from "@/lib/admin/audit";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const blocked = await authorizeCatalogWrite(request);
  if (blocked) return blocked;

  try {
    const { id } = await params;
    const narrativeId = parseInt(id);

    if (isNaN(narrativeId)) {
      return NextResponse.json(
        { success: false, error: "Invalid narrative ID" },
        { status: 400 }
      );
    }

    const [restored] = await db
      .update(narratives)
      .set({ isActive: true, updatedAt: new Date() })
      .where(eq(narratives.id, narrativeId))
      .returning();

    if (!restored) {
      return NextResponse.json(
        { success: false, error: "Narrative not found" },
        { status: 404 }
      );
    }

    await recordAdminAudit(request, {
      action: "restore",
      entityType: "narrative",
      entityId: narrativeId,
      detail: { name: restored.name },
    });

    return NextResponse.json({ success: true, data: restored });
  } catch (error) {
    console.error("[POST /api/narratives/[id]/restore]", error);
    return NextResponse.json(
      { success: false, error: "Failed to restore narrative" },
      { status: 500 }
    );
  }
}
