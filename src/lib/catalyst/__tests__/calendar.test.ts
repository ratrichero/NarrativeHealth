import { buildCatalystCalendar, type CalendarEvent } from "../calendar";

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
});
