// OPS-HEALTH — cảnh báo sớm cho dữ liệu và P3.
//
// Bổ sung cho BT-HEALTH (backtest settlement). Dùng cùng kênh alert
// (`dispatchCustomText` → Telegram / webhook / email / Radar Telegram), dedupe
// theo loại cảnh báo + cooldown để refresh nhiều lần trong ngày không dội kênh.
//
//   1. `data-gap`  — `narrative_health` hoặc `features` thiếu ngày trong 2 ngày
//                    đã qua (ví dụ scheduler sập 27/11–14/12 trước đây).
//   2. `p3-failed` — lượt chạy P3 vừa xong có narrative failed > 0.
//   3. `p3-stale`  — artifact P3 VALID mới nhất cũ hơn P3_STALE_AFTER_DAYS ngày
//                    (hoặc chưa từng có).
//
// Chưa cấu hình kênh nào → dispatch trả 0 → không đánh dấu đã gửi.

import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appSettings,
  features,
  narrativeHealth,
  p3NarrativeIntelligence,
} from "@/db/schema";
import { dispatchCustomText } from "@/lib/services/alert-delivery.service";
import { getBusinessDate } from "@/lib/utils";

export const DATA_GAP_LOOKBACK_DAYS = 2;
export const P3_STALE_AFTER_DAYS = 3;
export const DEFAULT_OPS_ALERT_COOLDOWN_HOURS = 24;

const STATE_KEY = "ops.data_health.state";
const KEEP_HOURS = 24 * 30;

/** Pure: dịch ngày YYYY-MM-DD theo số ngày (UTC, không phụ thuộc TZ máy chạy). */
export function shiftDate(dateLabel: string, deltaDays: number): string {
  const d = new Date(`${dateLabel}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** Pure: các ngày cần có dữ liệu (không gồm hôm nay — refresh có thể chưa chạy). */
export function expectedDataDays(today: string, lookback = DATA_GAP_LOOKBACK_DAYS): string[] {
  return Array.from({ length: lookback }, (_, i) => shiftDate(today, -(i + 1)));
}

/** Pure: ngày thiếu so với danh sách kỳ vọng. */
export function findMissingDataDays(present: string[], expected: string[]): string[] {
  const have = new Set(present.map((d) => d.slice(0, 10)));
  return expected.filter((d) => !have.has(d));
}

/** Pure: số ngày artifact P3 VALID mới nhất đã cũ (null = chưa từng có artifact). */
export function p3StaleAgeDays(
  latestWindowEnd: string | Date | null,
  today: string
): number | null {
  if (!latestWindowEnd) return null;
  const iso =
    latestWindowEnd instanceof Date
      ? latestWindowEnd.toISOString().slice(0, 10)
      : String(latestWindowEnd).slice(0, 10);
  const start = Date.parse(`${iso}T00:00:00.000Z`);
  const end = Date.parse(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

export function isP3Stale(ageDays: number | null): boolean {
  return ageDays === null || ageDays > P3_STALE_AFTER_DAYS;
}

export interface P3FailureOutcomeLike {
  narrativeId: number;
  narrativeName?: string | null;
  action: string;
  error?: string | null;
}

export interface P3FailureResultLike {
  failed: number;
  windowEnd?: string;
  outcomes: P3FailureOutcomeLike[];
}

/** Pure: message cảnh báo P3 fail. */
export function buildP3FailureMessage(result: P3FailureResultLike, today: string): string {
  const failed = result.outcomes.filter((o) => o.action === "failed");
  const lines = [
    `⚠️ [NarrativeHealth] P3 execution có narrative lỗi — ${today}`,
    "",
    `${result.failed}/${result.outcomes.length} narrative failed${
      result.windowEnd ? ` · cửa sổ ${result.windowEnd.slice(0, 10)}` : ""
    }.`,
  ];
  for (const outcome of failed.slice(0, 8)) {
    const reason = (outcome.error ?? "unknown").replace(/\s+/g, " ").slice(0, 160);
    lines.push(`- ${outcome.narrativeName ?? "unknown"} (#${outcome.narrativeId}): ${reason}`);
  }
  if (failed.length > 8) lines.push(`… và ${failed.length - 8} narrative khác.`);
  lines.push("", "Kiểm tra: log server [P3] và bảng p3_narrative_intelligence.");
  return lines.join("\n");
}

interface AlertState {
  alerted: Record<string, string>;
}

function cooldownHours(): number {
  const raw = process.env.OPS_ALERT_COOLDOWN_HOURS;
  const hours = raw == null || raw.trim() === "" ? DEFAULT_OPS_ALERT_COOLDOWN_HOURS : Number(raw);
  return Number.isFinite(hours)
    ? Math.min(168, Math.max(1, hours))
    : DEFAULT_OPS_ALERT_COOLDOWN_HOURS;
}

async function readState(): Promise<AlertState | null> {
  try {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, STATE_KEY)).limit(1);
    const value = row?.value;
    if (!value || typeof value !== "object" || Array.isArray(value)) return { alerted: {} };
    const raw = (value as { alerted?: unknown }).alerted;
    const alerted: Record<string, string> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [kind, at] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof at === "string" && Number.isFinite(Date.parse(at))) alerted[kind] = at;
      }
    }
    return { alerted };
  } catch {
    // Không đọc được dedupe → không gửi, tránh spam mỗi lần refresh.
    return null;
  }
}

async function writeState(state: AlertState, now: Date): Promise<void> {
  await db
    .insert(appSettings)
    .values({ key: STATE_KEY, value: state, updatedAt: now })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: state, updatedAt: now } });
}

/** Gửi cảnh báo nếu loại này chưa gửi trong cooldown. Trả về số kênh đã nhận. */
async function alertOnce(kind: string, label: string, message: string, now: Date): Promise<number> {
  const state = await readState();
  if (state === null) return 0;

  const at = Date.parse(state.alerted[kind] ?? "");
  const cutoff = now.getTime() - cooldownHours() * 3_600_000;
  if (Number.isFinite(at) && at >= cutoff) return 0;

  const delivered = await dispatchCustomText(label, message);
  if (delivered === 0) return 0;

  const nextAlerted = { ...state.alerted, [kind]: now.toISOString() };
  const keepAfter = now.getTime() - KEEP_HOURS * 3_600_000;
  for (const [key, value] of Object.entries(nextAlerted)) {
    if (Date.parse(value) < keepAfter) delete nextAlerted[key];
  }
  try {
    await writeState({ alerted: nextAlerted }, now);
  } catch (error) {
    console.warn(
      "[OPS-HEALTH] không lưu được state cảnh báo:",
      error instanceof Error ? error.message : String(error)
    );
  }
  return delivered;
}

function skipInNonProduction(): boolean {
  return process.env.NODE_ENV === "test" || process.env.RADAR_DEMO === "1";
}

export interface DataGapCheckResult {
  expected: string[];
  missingNarrativeHealth: string[];
  missingFeatures: string[];
  alerted: number;
}

export async function runDataGapCheck(now = new Date()): Promise<DataGapCheckResult> {
  const today = getBusinessDate(now);
  const expected = expectedDataDays(today);
  if (skipInNonProduction()) {
    return { expected, missingNarrativeHealth: [], missingFeatures: [], alerted: 0 };
  }

  const [nhRows, featRows] = await Promise.all([
    db
      .selectDistinct({ date: narrativeHealth.date })
      .from(narrativeHealth)
      .where(inArray(narrativeHealth.date, expected)),
    db
      .selectDistinct({ date: features.date })
      .from(features)
      .where(inArray(features.date, expected)),
  ]);

  const missingNarrativeHealth = findMissingDataDays(
    nhRows.map((r) => String(r.date)),
    expected
  );
  const missingFeatures = findMissingDataDays(
    featRows.map((r) => String(r.date)),
    expected
  );

  if (missingNarrativeHealth.length === 0 && missingFeatures.length === 0) {
    return { expected, missingNarrativeHealth, missingFeatures, alerted: 0 };
  }

  const lines = [
    `⚠️ [NarrativeHealth] Dữ liệu bị thiếu ngày — ${today}`,
    "",
    "Kỳ vọng có dữ liệu cho 2 ngày gần nhất:",
  ];
  if (missingNarrativeHealth.length > 0) {
    lines.push(`- narrative_health thiếu: ${missingNarrativeHealth.join(", ")}`);
  }
  if (missingFeatures.length > 0) {
    lines.push(`- features thiếu: ${missingFeatures.join(", ")}`);
  }
  lines.push("", "Chạy backfill rồi kiểm tra scheduler/refresh: scripts/backfill-p3-gap.ts.");

  const alerted = await alertOnce("data-gap", "Data gap health", lines.join("\n"), now);
  return { expected, missingNarrativeHealth, missingFeatures, alerted };
}

export interface P3StaleCheckResult {
  latestWindowDate: string | null;
  ageDays: number | null;
  stale: boolean;
  alerted: number;
}

export async function runP3StaleCheck(now = new Date()): Promise<P3StaleCheckResult> {
  const today = getBusinessDate(now);
  if (skipInNonProduction()) {
    return { latestWindowDate: null, ageDays: null, stale: false, alerted: 0 };
  }

  const [latestRow] = await db
    .select({ windowEnd: p3NarrativeIntelligence.windowEnd })
    .from(p3NarrativeIntelligence)
    .where(eq(p3NarrativeIntelligence.availabilityState, "VALID"))
    .orderBy(desc(p3NarrativeIntelligence.windowEnd))
    .limit(1);

  const latestWindowDate = latestRow
    ? new Date(latestRow.windowEnd).toISOString().slice(0, 10)
    : null;
  const ageDays = p3StaleAgeDays(latestWindowDate, today);
  const stale = isP3Stale(ageDays);
  if (!stale) {
    return { latestWindowDate, ageDays, stale: false, alerted: 0 };
  }

  const detail =
    latestWindowDate === null
      ? "Chưa có artifact P3 VALID nào."
      : `Artifact P3 VALID mới nhất: ${latestWindowDate} (${ageDays} ngày trước, ngưỡng ${P3_STALE_AFTER_DAYS} ngày).`;
  const message = [
    `⚠️ [NarrativeHealth] P3 artifact cũ hoặc thiếu — ${today}`,
    "",
    detail,
    "",
    "Kiểm tra scheduler P3 (FastAPI) và log server [P3].",
  ].join("\n");
  const alerted = await alertOnce("p3-stale", "P3 artifact health", message, now);
  return { latestWindowDate, ageDays, stale: true, alerted };
}

/** Gọi từ handleP3ExecuteRequest khi lượt chạy có failed > 0. */
export async function alertP3Failure(
  result: P3FailureResultLike,
  now = new Date()
): Promise<number> {
  if (result.failed <= 0 || skipInNonProduction()) return 0;
  const today = getBusinessDate(now);
  return alertOnce("p3-failed", "P3 execution health", buildP3FailureMessage(result, today), now);
}

/** Gộp các check gọi sau refresh (non-blocking ở caller). */
export async function runDataHealthChecks(now = new Date()): Promise<{
  gap: DataGapCheckResult;
  p3Stale: P3StaleCheckResult;
}> {
  const gap = await runDataGapCheck(now);
  const p3Stale = await runP3StaleCheck(now);
  return { gap, p3Stale };
}
