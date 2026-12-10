import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  adminAuditLog,
  coins,
  eventRisks,
  narratives,
  alertHistory,
  alertRules,
} from "@/db/schema";
import { and, desc, eq, gte, ilike, lte, or, sql } from "drizzle-orm";
import { toCsv, type CsvColumn } from "@/lib/admin/csv";

export const dynamic = "force-dynamic";

function csvResponse(filename: string, rows: Record<string, unknown>[], columns: CsvColumn[]) {
  return new NextResponse(toCsv(rows, columns), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const type = searchParams.get("type");
  const stamp = new Date().toISOString().slice(0, 10);

  try {
    if (type === "audit") {
      const q = searchParams.get("q");
      const entityType = searchParams.get("entityType");
      const action = searchParams.get("action");
      const actor = searchParams.get("actor");
      const conditions = [];
      if (entityType) conditions.push(eq(adminAuditLog.entityType, entityType));
      if (action) conditions.push(eq(adminAuditLog.action, action));
      if (actor) conditions.push(ilike(adminAuditLog.actor, `%${actor}%`));
      if (q) {
        conditions.push(
          or(
            ilike(adminAuditLog.action, `%${q}%`),
            ilike(adminAuditLog.entityType, `%${q}%`),
            ilike(adminAuditLog.actor, `%${q}%`),
            ilike(adminAuditLog.requestId, `%${q}%`)
          )
        );
      }
      const rows = await db
        .select()
        .from(adminAuditLog)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(adminAuditLog.createdAt))
        .limit(10_000);
      return csvResponse(`audit-log-${stamp}.csv`, rows as any[], [
        { key: "createdAt", label: "Time" },
        { key: "actor", label: "Actor" },
        { key: "action", label: "Action" },
        { key: "requestId", label: "Request ID" },
        { key: "entityType", label: "Entity type" },
        { key: "entityId", label: "Entity ID" },
        { key: "detail", label: "Detail" },
      ]);
    }

    if (type === "events") {
      const status = searchParams.get("status") ?? "active";
      const riskLevel = searchParams.get("riskLevel");
      const eventType = searchParams.get("eventType");
      const q = searchParams.get("q");
      const today = new Date().toISOString().slice(0, 10);
      const conditions = [];
      if (status === "active") conditions.push(eq(eventRisks.isActive, true));
      if (status === "expired") conditions.push(lte(eventRisks.expiresAt, today));
      if (riskLevel && riskLevel !== "all") conditions.push(eq(eventRisks.riskLevel, riskLevel));
      if (eventType && eventType !== "all") conditions.push(eq(eventRisks.eventType, eventType));
      if (q) conditions.push(ilike(eventRisks.title, `%${q}%`));
      const rows = await db
        .select()
        .from(eventRisks)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(eventRisks.eventDate))
        .limit(10_000);
      return csvResponse(`events-${stamp}.csv`, rows as any[], [
        { key: "id", label: "ID" },
        { key: "title", label: "Title" },
        { key: "eventType", label: "Event type" },
        { key: "eventDate", label: "Event date" },
        { key: "riskLevel", label: "Risk level" },
        { key: "riskScore", label: "Risk score" },
        { key: "coinId", label: "Coin ID" },
        { key: "expiresAt", label: "Expires at" },
        { key: "isActive", label: "Active" },
      ]);
    }

    if (type === "narratives") {
      const q = searchParams.get("q");
      const rows = await db
        .select()
        .from(narratives)
        .where(q ? or(ilike(narratives.name, `%${q}%`), ilike(narratives.description, `%${q}%`)) : undefined)
        .orderBy(narratives.name)
        .limit(10_000);
      return csvResponse(`narratives-${stamp}.csv`, rows as any[], [
        { key: "id", label: "ID" },
        { key: "name", label: "Name" },
        { key: "description", label: "Description" },
        { key: "isActive", label: "Active" },
      ]);
    }

    if (type === "coins") {
      const q = searchParams.get("q");
      const rows = await db
        .select()
        .from(coins)
        .where(
          q
            ? or(ilike(coins.symbol, `%${q}%`), ilike(coins.name, `%${q}%`))
            : undefined
        )
        .orderBy(coins.symbol)
        .limit(10_000);
      return csvResponse(`coins-${stamp}.csv`, rows as any[], [
        { key: "id", label: "ID" },
        { key: "symbol", label: "Symbol" },
        { key: "name", label: "Name" },
        { key: "binanceSpotSymbol", label: "Binance spot" },
        { key: "binanceFuturesSymbol", label: "Binance futures" },
        { key: "coingeckoId", label: "CoinGecko" },
        { key: "isActive", label: "Active" },
      ]);
    }

    if (type === "alerts") {
      const q = searchParams.get("q");
      const whereClause = q
        ? or(
            ilike(alertRules.name, `%${q}%`),
            ilike(alertRules.triggerType, `%${q}%`),
            ilike(alertHistory.acknowledgedBy, `%${q}%`),
            sql`${alertHistory.triggerDetail}::text ilike ${`%${q}%`}`
          )
        : undefined;
      const rows = await db
        .select({
          triggeredAt: alertHistory.triggeredAt,
          ruleName: alertRules.name,
          triggerType: alertRules.triggerType,
          acknowledgedAt: alertHistory.acknowledgedAt,
          acknowledgedBy: alertHistory.acknowledgedBy,
          triggerDetail: alertHistory.triggerDetail,
        })
        .from(alertHistory)
        .innerJoin(alertRules, eq(alertRules.id, alertHistory.ruleId))
        .where(whereClause)
        .orderBy(desc(alertHistory.triggeredAt))
        .limit(10_000);
      return csvResponse(`alert-history-${stamp}.csv`, rows as any[], [
        { key: "triggeredAt", label: "Time" },
        { key: "ruleName", label: "Rule" },
        { key: "triggerType", label: "Trigger" },
        { key: "acknowledgedBy", label: "Acknowledged by" },
        { key: "triggerDetail", label: "Detail" },
      ]);
    }

    return NextResponse.json({ success: false, error: "Unknown export type." }, { status: 400 });
  } catch (error) {
    console.error("[GET /api/admin/export]", error);
    return NextResponse.json({ success: false, error: "Export failed." }, { status: 500 });
  }
}
