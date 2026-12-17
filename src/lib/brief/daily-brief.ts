// A2 — Daily Intelligence Brief.
//
// Mỗi business date gửi 1 lần qua các kênh alert sẵn có (Telegram / Webhook /
// Resend / Radar Telegram), dedupe bằng app_settings['daily_brief_last_sent'].
// Trigger: hook cuối POST /api/refresh (giống BT-08 digest) — refresh chạy hằng
// ngày nên brief đi theo nhịp dữ liệu, không cần scheduler/thêm route mới.
//
// Nội dung là template facts-only (không gọi LLM): narrative đổi điểm nhiều
// nhất, catalyst sắp tới 7 ngày, cửa sổ P3 mới nhất. Chưa cấu hình kênh nào →
// dispatch trả 0 → KHÔNG đánh dấu đã gửi.

import { count, desc, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import {
  appSettings,
  narrativeHealth,
  narratives,
  p3NarrativeIntelligence,
  trackRecordSnapshots,
} from "@/db/schema";
import { getBusinessDate } from "@/lib/utils";
import { dispatchCustomText } from "@/lib/services/alert-delivery.service";
import {
  readRecentCatalystEvents,
  readUpcomingCatalystEvents,
  type CalendarEvent,
} from "@/lib/catalyst/calendar";

const DAILY_BRIEF_KEY = "daily_brief_last_sent";

export interface DailyBriefNarrative {
  name: string;
  score: number | null;
  previousScore: number | null;
  change: number | null;
  status: string | null;
}

export interface DailyBriefData {
  date: string;
  narratives: DailyBriefNarrative[];
  upcoming: CalendarEvent[];
  recent: CalendarEvent[];
  p3: { windowDate: string; count: number } | null;
  trackRecord?: { day: string; headHash: string } | null;
}

/** URL công khai để link trong brief bấm được trên Telegram. */
function publicLink(path: string): string {
  const base = (process.env.RADAR_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  return base ? `${base}${path}` : path;
}

function formatDate(dateLabel: string): string {
  const [y, m, d] = dateLabel.split("-");
  return y && m && d ? `${d}/${m}/${y}` : dateLabel;
}

function formatChange(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

/** Pure — render text brief (test được, không I/O). */
export function buildDailyBriefText(data: DailyBriefData): string {
  const lines: string[] = [];
  lines.push(`📊 [NarrativeHealth] Bản tin sáng — ${formatDate(data.date)}`);

  lines.push("");
  if (data.narratives.length > 0) {
    lines.push("🏆 Narrative đổi điểm nhiều nhất:");
    for (const item of data.narratives) {
      const score = item.score === null ? "—" : item.score.toFixed(1);
      const prev = item.previousScore === null ? "—" : item.previousScore.toFixed(1);
      const status = item.status ? ` · ${item.status}` : "";
      lines.push(`• ${item.name}: ${prev} → ${score} (${formatChange(item.change)})${status}`);
    }
  } else {
    lines.push("🏆 Narrative: chưa có dữ liệu điểm.");
  }

  lines.push("");
  if (data.upcoming.length > 0) {
    lines.push("📅 Catalyst sắp tới (7 ngày):");
    for (const event of data.upcoming.slice(0, 8)) {
      const symbols = event.symbols.length > 0 ? ` ${event.symbols.map((s) => `$${s}`).join(", ")}` : "";
      const narrative = event.narrative ? ` · ${event.narrative}` : "";
      lines.push(`• ${formatDate(event.date)} — ${event.type}${symbols}${narrative}: ${event.title}`);
    }
    if (data.upcoming.length > 8) {
      lines.push(`… và ${data.upcoming.length - 8} sự kiện khác (xem ${publicLink("/catalyst")})`);
    }
  } else {
    lines.push("📅 Catalyst sắp tới (7 ngày): chưa có sự kiện nào trong lịch.");
  }

  lines.push("");
  if (data.recent.length > 0) {
    lines.push("🆕 Catalyst gần đây (theo ngày đăng):");
    for (const event of data.recent.slice(0, 6)) {
      const symbols = event.symbols.length > 0 ? ` ${event.symbols.map((s) => `$${s}`).join(", ")}` : "";
      const narrative = event.narrative ? ` · ${event.narrative}` : "";
      lines.push(`• ${formatDate(event.date)} — ${event.type}${symbols}${narrative}: ${event.title}`);
    }
  } else {
    lines.push("🆕 Catalyst gần đây: chưa có tin mới trong 7 ngày.");
  }

  lines.push("");
  if (data.p3) {
    lines.push(`🧠 P3: cửa sổ ${formatDate(data.p3.windowDate)} · ${data.p3.count} narrative`);
  } else {
    lines.push("🧠 P3: chưa có artifact.");
  }

  if (data.trackRecord) {
    lines.push("");
    lines.push(
      `🔒 Track record: bản chụp ${formatDate(data.trackRecord.day)} · head ${data.trackRecord.headHash.slice(0, 12)} · ${publicLink("/track-record")}`
    );
  }

  lines.push("");
  lines.push(`Xem thêm: ${publicLink("/catalyst")} · ${publicLink("/radar")}`);
  lines.push("Thông tin tham khảo từ dữ liệu hệ thống, không phải khuyến nghị đầu tư.");
  return lines.join("\n");
}

function briefEnabled(): boolean {
  const raw = process.env.DAILY_BRIEF_ENABLED;
  if (raw == null || raw.trim() === "") return true;
  return !["0", "false", "off", "no"].includes(raw.trim().toLowerCase());
}

async function readDailyBriefData(today: string): Promise<DailyBriefData> {
  const [latest] = await db
    .select({ date: narrativeHealth.date })
    .from(narrativeHealth)
    .orderBy(desc(narrativeHealth.date))
    .limit(1);

  let narrativeRows: DailyBriefNarrative[] = [];
  if (latest) {
    const [prev] = await db
      .select({ date: narrativeHealth.date })
      .from(narrativeHealth)
      .where(lt(narrativeHealth.date, latest.date))
      .orderBy(desc(narrativeHealth.date))
      .limit(1);

    const rows = await db
      .select({
        name: narratives.name,
        date: narrativeHealth.date,
        healthScore: narrativeHealth.healthScore,
        previousScore: narrativeHealth.previousScore,
        scoreChange: narrativeHealth.scoreChange,
        status: narrativeHealth.status,
      })
      .from(narrativeHealth)
      .innerJoin(narratives, eq(narratives.id, narrativeHealth.narrativeId))
      .where(eq(narrativeHealth.date, latest.date));

    const prevRows = prev
      ? await db
          .select({ name: narratives.name, healthScore: narrativeHealth.healthScore })
          .from(narrativeHealth)
          .innerJoin(narratives, eq(narratives.id, narrativeHealth.narrativeId))
          .where(eq(narrativeHealth.date, prev.date))
      : [];
    const prevByName = new Map(prevRows.map((r) => [r.name, r.healthScore]));

    narrativeRows = rows
      .map((row) => {
        const previousScore =
          row.previousScore ?? prevByName.get(row.name) ?? null;
        const change =
          row.scoreChange ?? (previousScore !== null ? row.healthScore - previousScore : null);
        return {
          name: row.name,
          score: row.healthScore,
          previousScore,
          change,
          status: row.status,
        };
      })
      .sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
      .slice(0, 3);
  }

  let upcoming: CalendarEvent[] = [];
  try {
    upcoming = await readUpcomingCatalystEvents({ days: 7 });
  } catch (error) {
    console.warn(
      "[DAILY-BRIEF] Không đọc được catalyst sắp tới:",
      error instanceof Error ? error.message : String(error)
    );
  }

  let recent: CalendarEvent[] = [];
  try {
    recent = await readRecentCatalystEvents({ days: 7, limit: 20 });
  } catch (error) {
    console.warn(
      "[DAILY-BRIEF] Không đọc được catalyst gần đây:",
      error instanceof Error ? error.message : String(error)
    );
  }

  let p3: DailyBriefData["p3"] = null;
  try {
    const [latestP3] = await db
      .select({ windowEnd: p3NarrativeIntelligence.windowEnd })
      .from(p3NarrativeIntelligence)
      .orderBy(desc(p3NarrativeIntelligence.windowEnd))
      .limit(1);
    if (latestP3) {
      const [row] = await db
        .select({ n: count() })
        .from(p3NarrativeIntelligence)
        .where(eq(p3NarrativeIntelligence.windowEnd, latestP3.windowEnd));
      p3 = {
        windowDate: new Date(latestP3.windowEnd).toISOString().slice(0, 10),
        count: Number(row?.n ?? 0),
      };
    }
  } catch (error) {
    console.warn(
      "[DAILY-BRIEF] Không đọc được P3:",
      error instanceof Error ? error.message : String(error)
    );
  }

  let trackRecord: DailyBriefData["trackRecord"] = null;
  try {
    const [snapshot] = await db
      .select({ day: trackRecordSnapshots.day, headHash: trackRecordSnapshots.headHash })
      .from(trackRecordSnapshots)
      .orderBy(desc(trackRecordSnapshots.day))
      .limit(1);
    if (snapshot) {
      trackRecord = { day: String(snapshot.day).slice(0, 10), headHash: snapshot.headHash };
    }
  } catch (error) {
    console.warn(
      "[DAILY-BRIEF] Không đọc được track record snapshot:",
      error instanceof Error ? error.message : String(error)
    );
  }

  return { date: today, narratives: narrativeRows, upcoming, recent, p3, trackRecord };
}

/**
 * Gửi brief nếu hôm nay chưa gửi và có ít nhất 1 kênh cấu hình.
 * Lỗi mọi bước được caller (refresh hook) bọc try/catch riêng.
 */
export async function maybeSendDailyBrief(now = new Date()): Promise<{
  sent: boolean;
  reason: string;
  channels?: number;
}> {
  if (!briefEnabled()) return { sent: false, reason: "disabled" };

  const today = getBusinessDate(now);
  const [last] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, DAILY_BRIEF_KEY))
    .limit(1);
  if (((last?.value as { date?: string } | undefined)?.date) === today) {
    return { sent: false, reason: "already-sent" };
  }

  const data = await readDailyBriefData(today);
  const text = buildDailyBriefText(data);
  const channels = await dispatchCustomText(`Daily brief ${today}`, text);
  if (channels === 0) {
    return { sent: false, reason: "no-channel" };
  }

  await db
    .insert(appSettings)
    .values({ key: DAILY_BRIEF_KEY, value: { date: today }, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: { date: today }, updatedAt: new Date() },
    });

  return { sent: true, reason: "ok", channels };
}
