import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { watchlists, coins, healthScores, recommendations } from "@/db/schema";
import { and, eq, desc, inArray, isNull } from "drizzle-orm";
import { getHealthStatus, getBusinessDate } from "@/lib/utils";
import { authorizeWatchlistWrite, watchlistReadScope } from "@/lib/auth/guard";
import { isUniqueViolation } from "@/lib/db/errors";

export const dynamic = "force-dynamic";

function scopeWhere(userId: number | null) {
  return userId === null ? isNull(watchlists.userId) : eq(watchlists.userId, userId);
}

// GET - Get watchlist (của user đang đăng nhập, hoặc danh sách chung)
export async function GET(request: NextRequest) {
  try {
    const today = getBusinessDate();
    const userId = await watchlistReadScope(request);

    const watchlistItems = await db
      .select({
        id: watchlists.id,
        coinId: watchlists.coinId,
        note: watchlists.note,
        priority: watchlists.priority,
        symbol: coins.symbol,
        name: coins.name,
      })
      .from(watchlists)
      .innerJoin(coins, eq(coins.id, watchlists.coinId))
      .where(scopeWhere(userId))
      .orderBy(desc(watchlists.priority), watchlists.createdAt);

    if (watchlistItems.length === 0) {
      return NextResponse.json({ success: true, data: [] });
    }

    // PERF: trước đây 2 query cho MỖI coin (health + recommendation). Nay gom
    // còn đúng 2 query cho cả danh sách.
    const coinIds = watchlistItems.map((item) => item.coinId);

    const [healthRows, recRows] = await Promise.all([
      db
        .select({
          coinId: healthScores.coinId,
          healthScore: healthScores.healthScore,
          scoreChange: healthScores.scoreChange,
          confidenceScore: healthScores.confidenceScore,
        })
        .from(healthScores)
        .where(and(inArray(healthScores.coinId, coinIds), eq(healthScores.date, today))),
      db
        .select({ coinId: recommendations.coinId, signal: recommendations.signal })
        .from(recommendations)
        .where(and(inArray(recommendations.coinId, coinIds), eq(recommendations.date, today))),
    ]);

    const healthByCoin = new Map(healthRows.map((row) => [row.coinId, row]));
    const signalByCoin = new Map(recRows.map((row) => [row.coinId, row.signal]));

    const enrichedItems = watchlistItems.map((item) => {
      const health = healthByCoin.get(item.coinId);
      return {
        id: item.id,
        coinId: item.coinId,
        symbol: item.symbol,
        name: item.name,
        note: item.note,
        priority: item.priority,
        healthScore: health?.healthScore ?? null,
        scoreChange: health?.scoreChange ?? null,
        status: health ? getHealthStatus(health.healthScore) : null,
        signal: signalByCoin.get(item.coinId) ?? null,
        confidenceScore: health?.confidenceScore ?? null,
      };
    });

    return NextResponse.json({ success: true, data: enrichedItems });
  } catch (error) {
    console.error("Error fetching watchlist:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch watchlist" },
      { status: 500 }
    );
  }
}

// POST - Add coin to watchlist
export async function POST(request: NextRequest) {
  try {
    const scope = await authorizeWatchlistWrite(request);
    if (!scope.ok) return scope.response;

    const body = await request.json();
    const { coinId, note, priority } = body;

    if (!coinId || typeof coinId !== "number" || !Number.isInteger(coinId) || coinId <= 0) {
      return NextResponse.json(
        { success: false, error: "Coin ID is required" },
        { status: 400 }
      );
    }
    if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 1000)) {
      return NextResponse.json(
        { success: false, error: "Note must be a string of at most 1000 characters" },
        { status: 400 }
      );
    }
    if (priority !== undefined && priority !== null && (typeof priority !== "number" || !Number.isFinite(priority))) {
      return NextResponse.json(
        { success: false, error: "Priority must be a number" },
        { status: 400 }
      );
    }

    // Check if coin exists
    const [coin] = await db
      .select()
      .from(coins)
      .where(eq(coins.id, coinId))
      .limit(1);

    if (!coin) {
      return NextResponse.json(
        { success: false, error: "Coin not found" },
        { status: 404 }
      );
    }

    // Unique (user_id, coin_id) không chặn được trùng khi user_id NULL, nên
    // kiểm tra tường minh cho danh sách chung.
    if (scope.userId === null) {
      const [existing] = await db
        .select({ id: watchlists.id })
        .from(watchlists)
        .where(and(eq(watchlists.coinId, coinId), isNull(watchlists.userId)))
        .limit(1);
      if (existing) {
        return NextResponse.json(
          { success: false, error: "Coin is already in watchlist" },
          { status: 409 }
        );
      }
    }

    const [newItem] = await db
      .insert(watchlists)
      .values({
        coinId,
        userId: scope.userId,
        note: note || null,
        priority: priority || 0,
      })
      .returning();

    return NextResponse.json({ success: true, data: newItem }, { status: 201 });
  } catch (error: unknown) {
    console.error("Error adding to watchlist:", error);
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { success: false, error: "Coin is already in watchlist" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { success: false, error: "Failed to add to watchlist" },
      { status: 500 }
    );
  }
}
