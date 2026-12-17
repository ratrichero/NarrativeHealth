import { buildDailyBriefText, type DailyBriefData } from "../daily-brief";

describe("buildDailyBriefText", () => {
  it("renders narratives, upcoming catalysts and P3 window", () => {
    const data: DailyBriefData = {
      date: "2026-12-17",
      narratives: [
        { name: "AI", score: 68.5, previousScore: 62.5, change: 6, status: "HEALTHY" },
        { name: "RWA", score: 44, previousScore: 48, change: -4, status: "NEUTRAL" },
      ],
      upcoming: [
        {
          date: "2026-12-18",
          kind: "risk",
          type: "UNLOCK",
          title: "ARB unlock",
          description: null,
          symbols: ["ARB"],
          narrative: "L2",
          riskLevel: "HIGH",
          source: "event_risks",
          sourceUrl: null,
          dateBasis: "event_date",
        },
      ],
      recent: [
        {
          date: "2026-12-17",
          kind: "catalyst",
          type: "LISTING",
          title: "Binance lists XYZ",
          description: null,
          symbols: ["XYZ"],
          narrative: null,
          riskLevel: null,
          source: "BINANCE_ANNOUNCEMENT",
          sourceUrl: "https://example.com/xyz",
          dateBasis: "published_at",
          publishedAt: "2026-12-17T07:00:00.000Z",
        },
      ],
      p3: { windowDate: "2026-12-17", count: 7 },
      trackRecord: { day: "2026-12-16", headHash: "abcdef1234567890abcdef1234567890" },
    };

    const text = buildDailyBriefText(data);
    expect(text).toContain("Bản tin sáng — 17/12/2026");
    expect(text).toContain("AI: 62.5 → 68.5 (+6) · HEALTHY");
    expect(text).toContain("RWA: 48.0 → 44.0 (-4) · NEUTRAL");
    expect(text).toContain("18/12/2026 — UNLOCK $ARB · L2: ARB unlock");
    expect(text).toContain("Catalyst gần đây (theo ngày đăng)");
    expect(text).toContain("17/12/2026 — LISTING $XYZ: Binance lists XYZ");
    expect(text).toContain("P3: cửa sổ 17/12/2026 · 7 narrative");
    expect(text).toContain("Track record: bản chụp 16/12/2026 · head abcdef123456");
    expect(text).toContain("không phải khuyến nghị đầu tư");
  });

  it("handles empty data honestly", () => {
    const text = buildDailyBriefText({
      date: "2026-12-17",
      narratives: [],
      upcoming: [],
      recent: [],
      p3: null,
    });
    expect(text).toContain("Narrative: chưa có dữ liệu điểm");
    expect(text).toContain("chưa có sự kiện nào trong lịch");
    expect(text).toContain("chưa có tin mới trong 7 ngày");
    expect(text).toContain("P3: chưa có artifact");
    expect(text).not.toContain("Track record:");
  });
});
