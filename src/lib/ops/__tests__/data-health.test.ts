import {
  buildP3FailureMessage,
  expectedDataDays,
  findMissingDataDays,
  isP3Stale,
  p3StaleAgeDays,
  shiftDate,
} from "../data-health";

describe("data-health pure helpers", () => {
  it("lists previous days in UTC", () => {
    expect(shiftDate("2026-12-17", -1)).toBe("2026-12-16");
    expect(shiftDate("2026-12-01", -1)).toBe("2026-11-30");
    expect(expectedDataDays("2026-12-17")).toEqual(["2026-12-16", "2026-12-15"]);
  });

  it("finds missing data days", () => {
    expect(findMissingDataDays(["2026-12-16"], ["2026-12-16", "2026-12-15"])).toEqual([
      "2026-12-15",
    ]);
    expect(findMissingDataDays(["2026-12-16T00:00:00", "2026-12-15"], ["2026-12-16", "2026-12-15"])).toEqual([]);
  });

  it("detects stale P3 artifacts", () => {
    expect(p3StaleAgeDays("2026-12-17", "2026-12-17")).toBe(0);
    expect(p3StaleAgeDays("2026-12-14", "2026-12-17")).toBe(3);
    expect(p3StaleAgeDays("2026-12-13", "2026-12-17")).toBe(4);
    expect(p3StaleAgeDays(null, "2026-12-17")).toBeNull();
    expect(isP3Stale(3)).toBe(false);
    expect(isP3Stale(4)).toBe(true);
    expect(isP3Stale(null)).toBe(true);
  });

  it("builds P3 failure message with failed narratives", () => {
    const text = buildP3FailureMessage(
      {
        failed: 1,
        outcomes: [
          { narrativeId: 1, narrativeName: "AI", action: "skipped_existing" },
          { narrativeId: 6, narrativeName: "RESTAKING", action: "failed", error: "RS INSUFFICIENT_HISTORY" },
        ],
      },
      "2026-12-17"
    );
    expect(text).toContain("1/2 narrative failed");
    expect(text).toContain("RESTAKING (#6): RS INSUFFICIENT_HISTORY");
    expect(text).not.toContain("AI (#1)");
  });
});
