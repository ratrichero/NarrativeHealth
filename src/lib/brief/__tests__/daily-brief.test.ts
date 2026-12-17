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
        },
      ],
      p3: { windowDate: "2026-12-17", count: 7 },
    };

    const text = buildDailyBriefText(data);
    expect(text).toContain("Bản tin sáng — 17/12/2026");
    expect(text).toContain("AI: 62.5 → 68.5 (+6) · HEALTHY");
    expect(text).toContain("RWA: 48.0 → 44.0 (-4) · NEUTRAL");
    expect(text).toContain("18/12/2026 — UNLOCK $ARB · L2: ARB unlock");
    expect(text).toContain("P3: cửa sổ 17/12/2026 · 7 narrative");
    expect(text).toContain("không phải khuyến nghị đầu tư");
  });

  it("handles empty data honestly", () => {
    const text = buildDailyBriefText({
      date: "2026-12-17",
      narratives: [],
      upcoming: [],
      p3: null,
    });
    expect(text).toContain("Narrative: chưa có dữ liệu điểm");
    expect(text).toContain("chưa có sự kiện nào trong lịch");
    expect(text).toContain("P3: chưa có artifact");
  });
});
