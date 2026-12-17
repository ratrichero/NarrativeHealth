// RADAR-CALENDAR (A3) — lịch sự kiện sắp tới từ hai nguồn đã có:
//   • event_risks (unlock, hack, sự kiện hệ sinh thái — có narrative)
//   • catalyst_events (announcement Binance / unlock có eventDate)
//
// Kèm nhóm "catalyst gần đây" theo published_at cho các fact không có eventDate
// (news, listing, delisting, futures launch...), để lịch có nội dung ngay cả
// khi nguồn không cung cấp ngày hiệu lực.
//
// Chỉ đọc dữ liệu đã thu; không gọi mạng, không gọi LLM. Không suy đoán.

import { and, asc, desc, eq, gt, gte, isNotNull, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  catalystEvents,
  coinNarratives,
  coins,
  eventRisks,
  narratives,
} from "@/db/schema";
import { getBusinessDate } from "@/lib/utils";

export interface CalendarEvent {
  date: string; // YYYY-MM-DD (ICT)
  kind: "risk" | "catalyst";
  type: string;
  title: string;
  description: string | null;
  symbols: string[];
  narrative: string | null;
  riskLevel: string | null;
  source: string;
  sourceUrl: string | null;
  /** `published_at`: ngày đăng (dùng cho nhóm catalyst gần đây). */
  dateBasis: "event_date" | "published_at";
  /** ISO timestamp gốc khi date lấy từ published_at. */
  publishedAt?: string | null;
}

export interface CatalystCalendarDay {
  date: string;
  events: CalendarEvent[];
}

export interface CatalystCalendar {
  generatedAt: string;
  from: string;
  to: string;
  days: CatalystCalendarDay[];
  /** Catalyst không có event_date, nhóm theo ngày đăng (mới nhất trước). */
  recent: CalendarEvent[];
  total: number;
  note: string;
}

export const CATALYST_CALENDAR_NOTE =
  "Lịch gom sự kiện có ngày trong nguồn (event_risks + catalyst_events) và nhóm " +
  "catalyst gần đây theo ngày đăng cho fact không có ngày hiệu lực. " +
  "Đây là dữ kiện tham khảo, không phải dự báo hay khuyến nghị đầu tư.";

function addDays(dateLabel: string, days: number): string {
  const d = new Date(`${dateLabel}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function normalizeSymbols(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === "string")
    : [];
}

/** Pure: lọc theo khoảng ngày, bỏ trùng theo ngày + tiêu đề, gom theo ngày. */
export function buildCatalystCalendar(
  events: CalendarEvent[],
  options: { from: string; to: string; now?: number }
): CatalystCalendar {
  const byKey = new Map<string, CalendarEvent>();
  for (const event of events) {
    if (event.dateBasis !== "event_date") continue;
    if (!event.date || event.date < options.from || event.date > options.to) continue;
    const key = `${event.date}|${event.title.trim().toLowerCase()}`;
    const existing = byKey.get(key);
    // Cùng ngày + tiêu đề: giữ bản event_risks (có narrative/riskLevel).
    if (!existing || (existing.kind === "catalyst" && event.kind === "risk")) {
      byKey.set(key, event);
    }
  }
  const kept = Array.from(byKey.values());
  kept.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    // Sự kiện rủi ro (unlock/hack) đứng trước catalyst thông thường trong cùng ngày.
    if (a.kind !== b.kind) return a.kind === "risk" ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  const byDate = new Map<string, CalendarEvent[]>();
  for (const event of kept) {
    const list = byDate.get(event.date) ?? [];
    list.push(event);
    byDate.set(event.date, list);
  }

  return {
    generatedAt: new Date(options.now ?? Date.now()).toISOString(),
    from: options.from,
    to: options.to,
    days: Array.from(byDate.entries()).map(([date, dayEvents]) => ({ date, events: dayEvents })),
    recent: [],
    total: kept.length,
    note: CATALYST_CALENDAR_NOTE,
  };
}

/** Pure: lọc + sắp catalyst gần đây theo ngày đăng, bỏ trùng tiêu đề. */
export function buildRecentCatalysts(
  events: CalendarEvent[],
  options: { since: string; to: string; limit?: number }
): CalendarEvent[] {
  const seen = new Set<string>();
  const kept = events
    .filter((event) => event.dateBasis === "published_at")
    .filter((event) => event.date >= options.since && event.date <= options.to)
    .sort((a, b) => {
      const at = Date.parse(b.publishedAt ?? b.date);
      const bt = Date.parse(a.publishedAt ?? a.date);
      return at - bt;
    })
    .filter((event) => {
      const key = event.title.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return kept.slice(0, Math.max(0, options.limit ?? 30));
}

async function loadSymbolNarrativeMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const pairs = await db
      .select({ symbol: coins.symbol, narrativeName: narratives.name })
      .from(coins)
      .innerJoin(coinNarratives, eq(coinNarratives.coinId, coins.id))
      .innerJoin(narratives, eq(narratives.id, coinNarratives.narrativeId))
      .where(eq(coins.isActive, true));
    for (const pair of pairs) {
      if (!map.has(pair.symbol.toUpperCase())) {
        map.set(pair.symbol.toUpperCase(), pair.narrativeName);
      }
    }
  } catch (error) {
    console.warn(
      "[CATALYST-CALENDAR] Không đọc được map coin→narrative:",
      error instanceof Error ? error.message : String(error)
    );
  }
  return map;
}

/** Đọc sự kiện sắp tới trong `days` ngày kể từ hôm nay (giờ ICT). */
export async function readUpcomingCatalystEvents(options: {
  days?: number;
  now?: number;
} = {}): Promise<CalendarEvent[]> {
  const now = options.now ?? Date.now();
  const days = Math.min(60, Math.max(1, options.days ?? 14));
  const from = getBusinessDate(new Date(now));
  const to = addDays(from, days);

  const riskRows = await db
    .select({
      eventType: eventRisks.eventType,
      eventDate: eventRisks.eventDate,
      riskLevel: eventRisks.riskLevel,
      title: eventRisks.title,
      description: eventRisks.description,
      sourceUrl: eventRisks.sourceUrl,
      coinSymbol: coins.symbol,
      narrativeName: narratives.name,
    })
    .from(eventRisks)
    .leftJoin(coins, eq(coins.id, eventRisks.coinId))
    .leftJoin(narratives, eq(narratives.id, eventRisks.narrativeId))
    .where(
      and(
        eq(eventRisks.isActive, true),
        gte(eventRisks.eventDate, from),
        lte(eventRisks.eventDate, to)
      )
    )
    .orderBy(asc(eventRisks.eventDate))
    .limit(300);

  const events: CalendarEvent[] = riskRows.map((row) => ({
    date: row.eventDate,
    kind: "risk",
    type: row.eventType,
    title: row.title,
    description: row.description ?? null,
    symbols: row.coinSymbol ? [row.coinSymbol] : [],
    narrative: row.narrativeName ?? null,
    riskLevel: row.riskLevel ?? null,
    source: "event_risks",
    sourceUrl: row.sourceUrl ?? null,
    dateBasis: "event_date",
  }));

  const catRows = await db
    .select({
      type: catalystEvents.type,
      source: catalystEvents.source,
      title: catalystEvents.title,
      sourceUrl: catalystEvents.sourceUrl,
      symbols: catalystEvents.symbols,
      eventDate: catalystEvents.eventDate,
    })
    .from(catalystEvents)
    .where(
      and(
        gt(catalystEvents.expiresAt, new Date(now)),
        isNotNull(catalystEvents.eventDate),
        gte(catalystEvents.eventDate, from),
        lte(catalystEvents.eventDate, to)
      )
    )
    .orderBy(asc(catalystEvents.eventDate))
    .limit(300);

  const symbolToNarrative = await loadSymbolNarrativeMap();

  for (const row of catRows) {
    if (!row.eventDate) continue;
    const symbols = normalizeSymbols(row.symbols);
    const narrative =
      symbols.map((s) => symbolToNarrative.get(s.toUpperCase())).find(Boolean) ?? null;
    events.push({
      date: row.eventDate,
      kind: "catalyst",
      type: row.type,
      title: row.title,
      description: null,
      symbols,
      narrative,
      riskLevel: null,
      source: row.source,
      sourceUrl: row.sourceUrl,
      dateBasis: "event_date",
    });
  }

  return events;
}

/** Đọc catalyst gần đây theo published_at (cho fact không có event_date). */
export async function readRecentCatalystEvents(options: {
  days?: number;
  limit?: number;
  now?: number;
} = {}): Promise<CalendarEvent[]> {
  const now = options.now ?? Date.now();
  const days = Math.min(60, Math.max(1, options.days ?? 7));
  const since = new Date(now - days * 86_400_000);
  const today = getBusinessDate(new Date(now));

  const rows = await db
    .select({
      type: catalystEvents.type,
      source: catalystEvents.source,
      title: catalystEvents.title,
      sourceUrl: catalystEvents.sourceUrl,
      symbols: catalystEvents.symbols,
      publishedAt: catalystEvents.publishedAt,
    })
    .from(catalystEvents)
    .where(
      and(
        gt(catalystEvents.expiresAt, new Date(now)),
        gte(catalystEvents.publishedAt, since)
      )
    )
    .orderBy(desc(catalystEvents.publishedAt))
    .limit(200);

  const symbolToNarrative = await loadSymbolNarrativeMap();

  const events: CalendarEvent[] = rows.map((row) => {
    const symbols = normalizeSymbols(row.symbols);
    const publishedAt = new Date(row.publishedAt).toISOString();
    return {
      date: getBusinessDate(new Date(publishedAt)),
      kind: "catalyst" as const,
      type: row.type,
      title: row.title,
      description: null,
      symbols,
      narrative:
        symbols.map((s) => symbolToNarrative.get(s.toUpperCase())).find(Boolean) ?? null,
      riskLevel: null,
      source: row.source,
      sourceUrl: row.sourceUrl,
      dateBasis: "published_at" as const,
      publishedAt,
    };
  });

  return buildRecentCatalysts(events, {
    since: getBusinessDate(since),
    to: today,
    limit: options.limit ?? 30,
  });
}

export async function readCatalystCalendar(options: { days?: number; now?: number } = {}): Promise<CatalystCalendar> {
  const now = options.now ?? Date.now();
  const days = Math.min(60, Math.max(1, options.days ?? 14));
  const from = getBusinessDate(new Date(now));
  const to = addDays(from, days);
  const [events, recent] = await Promise.all([
    readUpcomingCatalystEvents({ days, now }),
    readRecentCatalystEvents({ days: 7, limit: 30, now }),
  ]);
  return { ...buildCatalystCalendar(events, { from, to, now }), recent };
}
