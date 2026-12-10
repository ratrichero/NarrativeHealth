import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { coins } from "@/db/schema";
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
    const coinId = parseInt(id);

    if (isNaN(coinId)) {
      return NextResponse.json(
        { success: false, error: "Invalid coin ID" },
        { status: 400 }
      );
    }

    const [restored] = await db
      .update(coins)
      .set({ isActive: true, updatedAt: new Date() })
      .where(eq(coins.id, coinId))
      .returning();

    if (!restored) {
      return NextResponse.json(
        { success: false, error: "Coin not found" },
        { status: 404 }
      );
    }

    await recordAdminAudit(request, {
      action: "restore",
      entityType: "coin",
      entityId: coinId,
      detail: { symbol: restored.symbol, name: restored.name },
    });

    return NextResponse.json({ success: true, data: restored });
  } catch (error) {
    console.error("[POST /api/coins/[id]/restore]", error);
    return NextResponse.json(
      { success: false, error: "Failed to restore coin" },
      { status: 500 }
    );
  }
}
