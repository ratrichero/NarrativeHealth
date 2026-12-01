import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { coins, coinNarratives, narratives } from "@/db/schema";
import { eq, sql, inArray } from "drizzle-orm";
import { authorizeCatalogWrite } from "@/lib/auth/guard";
import { isUniqueViolation } from "@/lib/db/errors";

export const dynamic = "force-dynamic";

// GET - List coins (phân trang để tránh payload lớn)
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const limitRaw = Number(searchParams.get("limit"));
    const offsetRaw = Number(searchParams.get("offset"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 200;
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.floor(offsetRaw) : 0;

    const allCoins = await db
      .select({
        id: coins.id,
        symbol: coins.symbol,
        name: coins.name,
        binanceSpotSymbol: coins.binanceSpotSymbol,
        binanceFuturesSymbol: coins.binanceFuturesSymbol,
        coingeckoId: coins.coingeckoId,
        hasFutures: coins.hasFutures,
        isActive: coins.isActive,
        createdAt: coins.createdAt,
      })
      .from(coins)
      .orderBy(coins.symbol)
      .limit(limit)
      .offset(offset);

    // Get narratives for each coin
    const coinNarrativesData = await db
      .select({
        coinId: coinNarratives.coinId,
        narrativeName: narratives.name,
      })
      .from(coinNarratives)
      .innerJoin(narratives, eq(narratives.id, coinNarratives.narrativeId));

    const narrativeMap = new Map<number, string[]>();
    for (const cn of coinNarrativesData) {
      if (!narrativeMap.has(cn.coinId)) {
        narrativeMap.set(cn.coinId, []);
      }
      narrativeMap.get(cn.coinId)!.push(cn.narrativeName);
    }

    const result = allCoins.map((c) => ({
      ...c,
      narratives: narrativeMap.get(c.id) || [],
      createdAt: c.createdAt.toISOString(),
    }));

    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    console.error("Error fetching coins:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch coins" },
      { status: 500 }
    );
  }
}

// POST - Create a new coin
export async function POST(request: NextRequest) {
  // AUTH-GUARD: catalog là dữ liệu dùng chung — chỉ admin được tạo.
  const blocked = await authorizeCatalogWrite(request);
  if (blocked) return blocked;

  try {
    const body = await request.json();
    const {
      symbol,
      name,
      binanceSpotSymbol,
      binanceFuturesSymbol,
      coingeckoId,
      narrativeIds,
    } = body;

    if (!symbol || typeof symbol !== "string" || symbol.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: "Symbol is required" },
        { status: 400 }
      );
    }
    if (symbol.trim().length > 20) {
      return NextResponse.json(
        { success: false, error: "Symbol must be at most 20 characters" },
        { status: 400 }
      );
    }

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: "Name is required" },
        { status: 400 }
      );
    }
    if (name.trim().length > 100) {
      return NextResponse.json(
        { success: false, error: "Name must be at most 100 characters" },
        { status: 400 }
      );
    }

    if (binanceSpotSymbol !== undefined && binanceSpotSymbol !== null && (typeof binanceSpotSymbol !== "string" || binanceSpotSymbol.trim().length > 30)) {
      return NextResponse.json(
        { success: false, error: "binanceSpotSymbol must be a string of at most 30 characters" },
        { status: 400 }
      );
    }
    if (binanceFuturesSymbol !== undefined && binanceFuturesSymbol !== null && (typeof binanceFuturesSymbol !== "string" || binanceFuturesSymbol.trim().length > 30)) {
      return NextResponse.json(
        { success: false, error: "binanceFuturesSymbol must be a string of at most 30 characters" },
        { status: 400 }
      );
    }
    if (coingeckoId !== undefined && coingeckoId !== null && (typeof coingeckoId !== "string" || coingeckoId.trim().length > 100)) {
      return NextResponse.json(
        { success: false, error: "coingeckoId must be a string of at most 100 characters" },
        { status: 400 }
      );
    }

    if (narrativeIds !== undefined && narrativeIds !== null) {
      if (!Array.isArray(narrativeIds) || !narrativeIds.every((id) => Number.isInteger(id) && id > 0)) {
        return NextResponse.json(
          { success: false, error: "narrativeIds must be an array of positive integers" },
          { status: 400 }
        );
      }
      const ids = narrativeIds as number[];
      if (ids.length > 0) {
        const existing = await db
          .select({ id: narratives.id })
          .from(narratives)
          .where(inArray(narratives.id, ids));
        if (existing.length !== ids.length) {
          return NextResponse.json(
            { success: false, error: "One or more narratives not found" },
            { status: 400 }
          );
        }
      }
    }

    // Create coin
    const [newCoin] = await db
      .insert(coins)
      .values({
        symbol: symbol.trim().toUpperCase(),
        name: name.trim(),
        binanceSpotSymbol: binanceSpotSymbol || null,
        binanceFuturesSymbol: binanceFuturesSymbol || null,
        coingeckoId: coingeckoId || null,
        hasFutures: !!binanceFuturesSymbol,
        isActive: true,
      })
      .returning();

    // Add narrative associations
    if (Array.isArray(narrativeIds) && narrativeIds.length > 0) {
      await db.insert(coinNarratives).values(
        narrativeIds.map((narrativeId: number, index: number) => ({
          coinId: newCoin.id,
          narrativeId,
          isPrimary: index === 0,
        }))
      );
    }

    return NextResponse.json({ success: true, data: newCoin }, { status: 201 });
  } catch (error: unknown) {
    console.error("Error creating coin:", error);
    // Drizzle bọc lỗi `pg` trong `cause`; đọc thẳng `error.code` không thấy 23505.
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { success: false, error: "Coin with this symbol already exists" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { success: false, error: "Failed to create coin" },
      { status: 500 }
    );
  }
}
