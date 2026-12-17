import {
  buildCatalystCalendar,
  buildRecentCatalysts,
  type CalendarEvent,
} from "../calendar";

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    date: "2026-12-18",
    kind: "catalyst",
    type: "NEWS",
    title: "Some event",
    description: null,
    symbols: ["BTC"],
    narrative: null,
    riskLevel: null,
    source: "RSS_COINDESK",
    sourceUrl: "https://example.com/a",
    dateBasis: "event_date",
    ...overrides,
  };
}

describe("buildCatalystCalendar", () => {
  it("keeps events inside the date range and groups by day", () => {
    const result = buildCatalystCalendar(
      [
        event({ date: "2026-12-17", title: "Before range" }),
        event({ date: "2026-12-18", title: "Day 18 A" }),
        event({ date: "2026-12-20", title: "Day 20 A" }),
        event({ date: "2026-12-30", title: "After range" }),
      ],
      { from: "2026-12-18", to: "2026-12-24", now: 0 }
    );

    expect(result.total).toBe(2);
    expect(result.days.map((d) => d.date)).toEqual(["2026-12-18", "2026-12-20"]);
    expect(result.days[0].events[0].title).toBe("Day 18 A");
  });

  it("deduplicates same day + title and puts risk events first", () => {
    const result = buildCatalystCalendar(
      [
        event({ date: "2026-12-18", kind: "catalyst", title: "ARB unlock" }),
        event({ date: "2026-12-18", kind: "risk", type: "UNLOCK", title: "ARB unlock", source: "event_risks" }),
        event({ date: "2026-12-18", kind: "risk", type: "HACK", title: "Z Hack", source: "event_risks" }),
      ],
      { from: "2026-12-18", to: "2026-12-24", now: 0 }
    );

    const events = result.days[0].events;
    expect(events).toHaveLength(2);
    expect(events[0].kind).toBe("risk");
    expect(events[0].title).toBe("ARB unlock");
  });

  it("keeps published_at events out of the upcoming days", () => {
    const result = buildCatalystCalendar(
      [
        event({ date: "2026-12-17", title: "News without event date", dateBasis: "published_at", publishedAt: "2026-12-17T07:00:00.000Z" }),
      ],
      { from: "2026-12-17", to: "2026-12-24", now: 0 }
    );
    expect(result.total).toBe(0);
    expect(result.days).toHaveLength(0);
  });
});

describe("buildRecentCatalysts", () => {
  it("filters by published window, dedupes titles and sorts newest first", () => {
    const recent = buildRecentCatalysts(
      [
        event({ date: "2026-12-15", title: "Old news", dateBasis: "published_at", publishedAt: "2026-12-15T01:00:00.000Z" }),
        event({ date: "2026-12-10", title: "Too old", dateBasis: "published_at", publishedAt: "2026-12-10T01:00:00.000Z" }),
        event({ date: "2026-12-17", title: "Listing A", dateBasis: "published_at", publishedAt: "2026-12-17T01:00:00.000Z" }),
        event({ date: "2026-12-16", title: "listing a", dateBasis: "published_at", publishedAt: "2026-12-16T01:00:00.000Z" }),
        event({ date: "2026-12-17", title: "Upcoming A", dateBasis: "event_date" }),
      ],
      { since: "2026-12-11", to: "2026-12-17", limit: 10 }
    );
    expect(recent.map((e) => e.title)).toEqual(["Listing A", "Old news"]);
  });
});
