// Bản in công khai theo ngày: đủ dữ liệu để kiểm chứng "hôm đó hệ thống nói gì"
// mà không phụ thuộc trạng thái hiện tại của dashboard. Chỉ đọc, không ghi.

import { db } from "@/db";
import {
  coins,
  healthScores,
  narrativeHealth,
  narratives,
  topRecommendationPicks,
} from "@/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { nonCryptoCoinExistsSql } from "@/lib/market/universe";

export interface DailyReportNarrative {
  id: number;
  name: string;
  healthScore: number | null;
  scoreChange: number | null;
  avgConfidence: number | null;
}

export interface DailyReportCoin {
  id: number;
  symbol: string;
  name: string;
  healthScore: number;
  scoreChange: number | null;
}

export interface DailyReportPick {
  symbol: string;
  direction: string;
  pickKind: string;
  hasSetup: boolean;
  entryLow: number | null;
  entryHigh: number | null;
  tp1: number | null;
  stopLoss: number | null;
  healthScore: number | null;
  signal: string;
  backtestStatus: string;
}

export interface DailyReport {
  date: string;
  narratives: DailyReportNarrative[];
  strongest: DailyReportCoin[];
  weakest: DailyReportCoin[];
  picks: DailyReportPick[];
}

/** YYYY-MM-DD và ngày có thật (loại 2026-02-31). */
export function isValidReportDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function getDailyReport(date: string): Promise<DailyReport | null> {
  const narrativeRows = await db
    .select({
      id: narratives.id,
      name: narratives.name,
      healthScore: narrativeHealth.healthScore,
      scoreChange: narrativeHealth.scoreChange,
      avgConfidence: narrativeHealth.avgConfidence,
    })
    .from(narrativeHealth)
    .innerJoin(narratives, eq(narratives.id, narrativeHealth.narrativeId))
    .where(and(eq(narrativeHealth.date, date), eq(narratives.isActive, true)))
    .orderBy(desc(narrativeHealth.healthScore));

  if (narrativeRows.length === 0) return null;

  const moverRows = await db
    .select({
      id: coins.id,
      symbol: coins.symbol,
      name: coins.name,
      healthScore: healthScores.healthScore,
      scoreChange: healthScores.scoreChange,
    })
    .from(healthScores)
    .innerJoin(coins, eq(coins.id, healthScores.coinId))
    .where(
      and(
        eq(healthScores.date, date),
        eq(coins.isActive, true),
        // UNIVERSE-01: tokenized equity không phải crypto pick.
        sql`NOT (${nonCryptoCoinExistsSql(healthScores.coinId)})`
      )
    )
    .orderBy(desc(healthScores.healthScore));

  const strongest = moverRows.slice(0, 5);
  const weakest = moverRows.slice(-5).reverse();

  const pickRows = await db
    .select({
      symbol: topRecommendationPicks.symbol,
      direction: topRecommendationPicks.direction,
      pickKind: topRecommendationPicks.pickKind,
      hasSetup: topRecommendationPicks.hasSetup,
      entryLow: topRecommendationPicks.entryLow,
      entryHigh: topRecommendationPicks.entryHigh,
      tp1: topRecommendationPicks.tp1,
      stopLoss: topRecommendationPicks.stopLoss,
      healthScore: topRecommendationPicks.healthScore,
      signal: topRecommendationPicks.signal,
      backtestStatus: topRecommendationPicks.backtestStatus,
    })
    .from(topRecommendationPicks)
    .where(eq(topRecommendationPicks.dataDate, date))
    .orderBy(topRecommendationPicks.slot);

  const numberOrNull = (value: string | null) => (value == null ? null : Number(value));

  return {
    date,
    narratives: narrativeRows,
    strongest,
    weakest,
    picks: pickRows.map((p) => ({
      ...p,
      entryLow: numberOrNull(p.entryLow),
      entryHigh: numberOrNull(p.entryHigh),
      tp1: numberOrNull(p.tp1),
      stopLoss: numberOrNull(p.stopLoss),
    })),
  };
}
