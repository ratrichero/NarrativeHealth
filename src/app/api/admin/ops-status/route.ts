import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  schedulerLogs,
  eventRisks,
  catalystEvents,
  marketPriceDaily,
  coins,
  adminAuditLog,
} from "@/db/schema";
import { desc, eq, and, gte, lte, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

/** Một bảng lỗi/không tồn tại không được làm sập cả panel vận hành. */
async function safe<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.error("[GET /api/admin/ops-status] partial failure", error);
    return fallback;
  }
}

export async function GET(_request: NextRequest) {
  const today = new Date().toISOString().slice(0, 10);
  const hours = (name: string, fallback: number) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const thresholds = {
    priceHours: hours("OPS_PRICE_STALE_HOURS", 48),
    catalystHours: hours("OPS_CATALYST_STALE_HOURS", 48),
    eventHours: hours("OPS_EVENT_STALE_HOURS", 48),
  };
  const in7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const [lastRuns, freshness, counts, upcomingEvents, recentAudit] = await Promise.all([
    safe(() => db.select().from(schedulerLogs).orderBy(desc(schedulerLogs.startedAt)).limit(10), [] as any[]),
    safe(
      async () => {
        const [prices] = await db
          .select({ value: sql<string | null>`max(${marketPriceDaily.date})` })
          .from(marketPriceDaily);
        const [catalyst] = await db
          .select({ value: sql<string | null>`max(${catalystEvents.fetchedAt})` })
          .from(catalystEvents);
        const [events] = await db
          .select({ value: sql<string | null>`max(${eventRisks.createdAt})` })
          .from(eventRisks);
        return {
          pricesDate: prices?.value ?? null,
          catalystFetchedAt: catalyst?.value ?? null,
          eventsCreatedAt: events?.value ?? null,
        };
      },
      { pricesDate: null, catalystFetchedAt: null, eventsCreatedAt: null } as {
        pricesDate: string | null;
        catalystFetchedAt: string | null;
        eventsCreatedAt: string | null;
      }
    ),
    safe(
      async () => {
        const [inactiveCoins] = await db
          .select({ n: sql<number>`count(*)` })
          .from(coins)
          .where(eq(coins.isActive, false));
        const [inactiveEvents] = await db
          .select({ n: sql<number>`count(*)` })
          .from(eventRisks)
          .where(eq(eventRisks.isActive, false));
        return {
          inactiveCoins: Number(inactiveCoins?.n ?? 0),
          inactiveEvents: Number(inactiveEvents?.n ?? 0),
        };
      },
      { inactiveCoins: 0, inactiveEvents: 0 }
    ),
    safe(
      async () => {
        const [row] = await db
          .select({ n: sql<number>`count(*)` })
          .from(eventRisks)
          .where(
            and(
              eq(eventRisks.isActive, true),
              gte(eventRisks.expiresAt, today),
              lte(eventRisks.expiresAt, in7Days)
            )
          );
        return Number(row?.n ?? 0);
      },
      0
    ),
    safe(() => db.select().from(adminAuditLog).orderBy(desc(adminAuditLog.createdAt)).limit(5), [] as any[]),
  ]);

  const running = lastRuns.find((run: any) => run.status === "STARTED") ?? null;
  const lastCompleted = lastRuns.find((run: any) => run.status === "COMPLETED") ?? null;
  const lastFailed = lastRuns.find((run: any) => run.status === "FAILED") ?? null;

  return NextResponse.json(
    {
      success: true,
      data: {
        running,
        lastCompleted,
        lastFailed,
        lastRuns,
        freshness,
        counts,
        upcomingEvents,
        recentAudit,
        thresholds,
      },
    },
    { headers: { "cache-control": "no-store" } }
  );
}
