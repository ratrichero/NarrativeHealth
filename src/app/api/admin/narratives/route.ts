import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { narratives, coinNarratives, coins } from "@/db/schema";
import { and, eq, ilike, inArray, or, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(Math.max(Math.floor(Number(searchParams.get("limit") ?? 50)), 1), 200);
    const offset = Math.max(Math.floor(Number(searchParams.get("offset") ?? 0)), 0);
    const q = searchParams.get("q")?.trim();
    const status = searchParams.get("status");

    const conditions = [];
    if (q) {
      conditions.push(
        or(ilike(narratives.name, `%${q}%`), ilike(narratives.description, `%${q}%`))
      );
    }
    if (status === "active") conditions.push(eq(narratives.isActive, true));
    if (status === "inactive") conditions.push(eq(narratives.isActive, false));
    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(narratives)
      .where(whereClause);

    const rows = await db
      .select({
        id: narratives.id,
        name: narratives.name,
        description: narratives.description,
        isActive: narratives.isActive,
        createdAt: narratives.createdAt,
      })
      .from(narratives)
      .where(whereClause)
      .orderBy(narratives.name)
      .limit(limit)
      .offset(offset);

    const ids = rows.map((row) => row.id);
    const coinCounts = ids.length
      ? await db
          .select({
            narrativeId: coinNarratives.narrativeId,
            count: sql<number>`count(*)::int`,
          })
          .from(coinNarratives)
          .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
          .where(and(eq(coins.isActive, true), inArray(coinNarratives.narrativeId, ids)))
          .groupBy(coinNarratives.narrativeId)
      : [];
    const countMap = new Map(coinCounts.map((row) => [row.narrativeId, Number(row.count)]));

    return NextResponse.json(
      {
        success: true,
        data: rows.map((row) => ({
          ...row,
          coinCount: countMap.get(row.id) ?? 0,
          createdAt: row.createdAt.toISOString(),
        })),
      },
      { headers: { "X-Total-Count": String(total ?? 0), "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/admin/narratives]", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch narratives" },
      { status: 500 }
    );
  }
}
