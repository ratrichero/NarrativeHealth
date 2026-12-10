import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { narratives,
  narrativeHealth,
  coinNarratives,
  coins,
  healthScores,
  recommendations,
  features,
} from "@/db/schema";
import { eq, and, desc, gte, sql, inArray } from "drizzle-orm";
import { getHealthStatus, getBusinessDate } from "@/lib/utils";
import { getLatestValidP3Intelligence } from "@/lib/services/p3-intelligence.service";
import { getP3IntelligenceHistory } from "@/lib/services/p3-intelligence-history.service";
import { getP4DecisionSupport } from "@/lib/p4/service";
import { productionActionReadService } from "@/lib/p5/read/production";
import type { P3IntelligenceViewModel } from "@/lib/types/p3-intelligence";
import type { P3IntelligenceHistoryViewModel } from "@/lib/types/p3-intelligence-history";
import type { P4DecisionSupportViewModel } from "@/lib/p4/types";
import type { P5ActionDecisionReadViewModel } from "@/lib/p5/types";

export const dynamic = "force-dynamic";

// GET - Get narrative details
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const narrativeId = parseInt(id);

    if (isNaN(narrativeId)) {
      return NextResponse.json(
        { success: false, error: "Invalid narrative ID" },
        { status: 400 }
      );
    }

    // Get narrative
    const [narrative] = await db
      .select()
      .from(narratives)
      .where(eq(narratives.id, narrativeId))
      .limit(1);

    if (!narrative) {
      return NextResponse.json(
        { success: false, error: "Narrative not found" },
        { status: 404 }
      );
    }

    // BUSINESS DATE: phải dùng Asia/Ho_Chi_Minh như mọi route khác. Trước đây
    // dùng UTC nên từ 00:00–07:00 giờ VN trang narrative đọc dữ liệu hôm qua.
    const today = getBusinessDate();
    const thirtyDaysAgo = getBusinessDate(new Date(Date.now() - 30 * 86400000));

    // Get narrative health
    const [currentHealth] = await db
      .select()
      .from(narrativeHealth)
      .where(and(eq(narrativeHealth.narrativeId, narrativeId), eq(narrativeHealth.date, today)))
      .limit(1);

    // Get health history
    const healthHistory = await db
      .select({
        date: narrativeHealth.date,
        score: narrativeHealth.healthScore,
      })
      .from(narrativeHealth)
      .where(
        and(eq(narrativeHealth.narrativeId, narrativeId), gte(narrativeHealth.date, thirtyDaysAgo))
      )
      .orderBy(narrativeHealth.date);

    // Get coins in this narrative with their health data
    const coinsInNarrative = await db
      .select({
        coinId: coinNarratives.coinId,
        isPrimary: coinNarratives.isPrimary,
        symbol: coins.symbol,
        name: coins.name,
      })
      .from(coinNarratives)
      .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
      .where(and(eq(coinNarratives.narrativeId, narrativeId), eq(coins.isActive, true)));

    // PERF: trước đây 3 query cho MỖI coin. Nay gom còn 3 query cho cả narrative.
    let coinDetails: Array<{
      id: number;
      symbol: string;
      name: string;
      healthScore: number;
      scoreChange: number | null;
      status: ReturnType<typeof getHealthStatus>;
      signal: string;
      reason: string;
      confidenceScore: number | null;
      trendScore: number | null;
      derivativeScore: number | null;
      volumeScore: number | null;
      momentumScore: number | null;
    }> = [];

    if (coinsInNarrative.length > 0) {
      const coinIds = coinsInNarrative.map((coin) => coin.coinId);

      const [healthRows, recRows, featureRows] = await Promise.all([
        db
          .select()
          .from(healthScores)
          .where(and(inArray(healthScores.coinId, coinIds), eq(healthScores.date, today))),
        db
          .select()
          .from(recommendations)
          .where(and(inArray(recommendations.coinId, coinIds), eq(recommendations.date, today))),
        db
          .select()
          .from(features)
          .where(and(inArray(features.coinId, coinIds), eq(features.date, today)))
          .orderBy(desc(features.createdAt)),
      ]);

      const healthByCoin = new Map(healthRows.map((row) => [row.coinId, row]));
      const recByCoin = new Map(recRows.map((row) => [row.coinId, row]));
      const featureByCoin = new Map<number, (typeof featureRows)[number]>();
      for (const row of featureRows) {
        if (!featureByCoin.has(row.coinId)) featureByCoin.set(row.coinId, row);
      }

      coinDetails = coinsInNarrative.map((coin) => {
        const health = healthByCoin.get(coin.coinId);
        const rec = recByCoin.get(coin.coinId);
        const feature = featureByCoin.get(coin.coinId);

        return {
          id: coin.coinId,
          symbol: coin.symbol,
          name: coin.name,
          healthScore: health?.healthScore || 50,
          scoreChange: health?.scoreChange || null,
          status: getHealthStatus(health?.healthScore || 50),
          signal: rec?.signal || "OBSERVE",
          reason: rec?.reason || "",
          confidenceScore: feature?.confidenceScore || null,
          trendScore: feature?.trendScore || null,
          derivativeScore: feature?.derivativeScore || null,
          volumeScore: feature?.volumeScore || null,
          momentumScore: feature?.momentumScore || null,
        };
      });
    }

    // Sort by health score descending
    coinDetails.sort((a, b) => b.healthScore - a.healthScore);

    // Read-only P3 Intelligence (latest VALID artifact). A P3 read failure
    // must never take down the narrative page — degrade to null instead.
    let p3Intelligence: P3IntelligenceViewModel | null = null;
    try {
      p3Intelligence = await getLatestValidP3Intelligence(narrativeId);
    } catch (error) {
      console.error("P3 Intelligence read failed:", error);
    }

    // Read-only P3 Historical Intelligence (same-identity series + trend).
    // Same degradation contract: any failure yields null, never a 500.
    let p3IntelligenceHistory: P3IntelligenceHistoryViewModel | null = null;
    try {
      p3IntelligenceHistory = await getP3IntelligenceHistory(narrativeId);
    } catch (error) {
      console.error("P3 Intelligence History read failed:", error);
    }

    // P4 Decision Support (read-time derived; P4-02 §10 — additive field).
    // The service already degrades to null internally; the route-level guard
    // keeps the endpoint resilient even if the service boundary changes.
    let p4DecisionSupport: P4DecisionSupportViewModel | null = null;
    try {
      p4DecisionSupport = await getP4DecisionSupport(narrativeId);
    } catch (error) {
      console.error("P4 Decision Support read failed:", error);
    }

    // -----------------------------------------------------------------------
    // P5-06: Canonical read model (additive — reads persisted artifact)
    // -----------------------------------------------------------------------
    // The read model surfaces the persisted P5 decision through the canonical
    // narrative response, eliminating the need for a separate fetch. This is
    // a READ operation — no evaluation, no persistence, no duplicate pipeline.
    let p5ActionRead: P5ActionDecisionReadViewModel | null = null;
    try {
      p5ActionRead = await productionActionReadService.getNarrativeActionReadView(narrativeId);
    } catch (error) {
      console.error("P5 Action Read failed:", error);
    }

    return NextResponse.json({
      success: true,
      data: {
        id: narrative.id,
        name: narrative.name,
        description: narrative.description,
        isActive: narrative.isActive,
        healthScore: currentHealth?.healthScore || 50,
        previousScore: currentHealth?.previousScore || null,
        scoreChange: currentHealth?.scoreChange || null,
        status: getHealthStatus(currentHealth?.healthScore || 50),
        avgConfidence: currentHealth?.avgConfidence || null,
        narrativeHealth: currentHealth ? {
          weightingMethod: currentHealth.weightingMethod,
          weightDetails: currentHealth.weightDetails,
        } : null,
        coins: coinDetails,
        healthHistory: healthHistory.map((h) => ({
          date: h.date,
          score: h.score,
        })),
        p3Intelligence,
        p3IntelligenceHistory,
        p4DecisionSupport,
        // P5-06: canonical read model — persisted artifact → UI in one response.
        // GET không được chạy pipeline/persist (trước đây mỗi lượt xem trang là
        // một lần ghi DB); evaluation chỉ chạy trong refresh/admin.
        p5ActionDecision: p5ActionRead ?? null,
      },
    });
  } catch (error) {
    console.error("Error fetching narrative:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch narrative" },
      { status: 500 }
    );
  }
}

// PUT - Update narrative
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // AUTH-GUARD: sửa catalog chỉ admin. Import động để GET (được test riêng)
  // không kéo theo `jose`/session vào module graph.
  const { authorizeCatalogWrite } = await import("@/lib/auth/guard");
  const blocked = await authorizeCatalogWrite(request);
  if (blocked) return blocked;

  try {
    const { id } = await params;
    const narrativeId = parseInt(id);
    const body = await request.json();
    const { name, description, isActive } = body;

    if (name !== undefined) {
      if (typeof name !== "string" || name.trim().length === 0) {
        return NextResponse.json(
          { success: false, error: "Name must be a non-empty string" },
          { status: 400 }
        );
      }
      if (name.trim().length > 100) {
        return NextResponse.json(
          { success: false, error: "Name must be at most 100 characters" },
          { status: 400 }
        );
      }
    }
    if (description !== undefined && description !== null && typeof description !== "string") {
      return NextResponse.json(
        { success: false, error: "Description must be a string or null" },
        { status: 400 }
      );
    }
    if (description !== undefined && typeof description === "string" && description.length > 2000) {
      return NextResponse.json(
        { success: false, error: "Description must be at most 2000 characters" },
        { status: 400 }
      );
    }
    if (isActive !== undefined && typeof isActive !== "boolean") {
      return NextResponse.json(
        { success: false, error: "isActive must be a boolean" },
        { status: 400 }
      );
    }

    if (isNaN(narrativeId)) {
      return NextResponse.json(
        { success: false, error: "Invalid narrative ID" },
        { status: 400 }
      );
    }

    const updateData: Partial<{
      name: string;
      description: string | null;
      isActive: boolean;
      updatedAt: Date;
    }> = { updatedAt: new Date() };

    if (name !== undefined) updateData.name = name.trim();
    if (description !== undefined) updateData.description = description;
    if (isActive !== undefined) updateData.isActive = isActive;

    const [updated] = await db
      .update(narratives)
      .set(updateData)
      .where(eq(narratives.id, narrativeId))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { success: false, error: "Narrative not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    console.error("Error updating narrative:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update narrative" },
      { status: 500 }
    );
  }
}

// DELETE - Delete narrative
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // AUTH-GUARD: xoá catalog chỉ admin (import động — xem PUT).
  const { authorizeCatalogWrite } = await import("@/lib/auth/guard");
  const { recordAdminAudit } = await import("@/lib/admin/audit");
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

    const [updated] = await db
      .update(narratives)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(narratives.id, narrativeId))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { success: false, error: "Narrative not found" },
        { status: 404 }
      );
    }

    await recordAdminAudit(request, {
      action: "soft_delete",
      entityType: "narrative",
      entityId: narrativeId,
      detail: { name: updated.name },
    });

    return NextResponse.json({ success: true, data: { deleted: true, soft: true } });
  } catch (error) {
    console.error("Error deleting narrative:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete narrative" },
      { status: 500 }
    );
  }
}
