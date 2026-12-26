import {
  ACCURACY_CONSISTENCY_VERSION,
  CANDLE_ALIGNMENT_NOTE,
  DEFAULT_ACCURACY_CONSISTENCY_DAYS,
  DIRECTIONAL_RULE,
  ENTRY_AWARE_POPULATION_NOTE,
  ENTRY_AWARE_REFERENCE_PATH,
  LATE_THRESHOLDS_HOURS,
  MAX_ACCURACY_CONSISTENCY_DAYS,
  POPULATION_RULE,
  UNKNOWN_GROUP,
  clampAccuracyConsistencyDays,
  directionalWinRatePct,
  episodeToSnapshotRatio,
  normalizeGroupKey,
  round,
} from "@/lib/market/accuracy-consistency";
import { MAX_LOG_ROWS } from "@/lib/market/prediction-quality";

describe("NH-03B accuracy consistency — logic thuần", () => {
  it("kẹp days: mặc định 30, tối đa 90, tối thiểu 1", () => {
    expect(clampAccuracyConsistencyDays(undefined)).toBe(DEFAULT_ACCURACY_CONSISTENCY_DAYS);
    expect(clampAccuracyConsistencyDays("abc")).toBe(30);
    expect(clampAccuracyConsistencyDays(0)).toBe(30);
    expect(clampAccuracyConsistencyDays(-5)).toBe(30);
    expect(clampAccuracyConsistencyDays(1)).toBe(1);
    expect(clampAccuracyConsistencyDays(30)).toBe(30);
    expect(clampAccuracyConsistencyDays(90)).toBe(90);
    expect(clampAccuracyConsistencyDays(200)).toBe(MAX_ACCURACY_CONSISTENCY_DAYS);
    expect(clampAccuracyConsistencyDays("45.9")).toBe(45);
  });

  it("nhóm null/undefined/rỗng vào unknown, không gộp vào giá trị khác", () => {
    expect(normalizeGroupKey(null)).toBe(UNKNOWN_GROUP);
    expect(normalizeGroupKey(undefined)).toBe(UNKNOWN_GROUP);
    expect(normalizeGroupKey("")).toBe(UNKNOWN_GROUP);
    expect(normalizeGroupKey("  ")).toBe(UNKNOWN_GROUP);
    expect(normalizeGroupKey("risk-on")).toBe("risk-on");
    expect(normalizeGroupKey(" continuation ")).toBe("continuation");
  });

  it("directional win rate dùng mẫu số n_directional; mẫu số 0 → null", () => {
    expect(directionalWinRatePct(3, 4)).toBe(75);
    expect(directionalWinRatePct(1, 3)).toBe(33.33);
    expect(directionalWinRatePct(0, 0)).toBeNull();
    expect(directionalWinRatePct(2, -1)).toBeNull();
    expect(directionalWinRatePct(Number.NaN, 4)).toBeNull();
  });

  it("episode_to_snapshot_ratio là tỷ lệ cấu trúc; snapshot 0 → null", () => {
    expect(episodeToSnapshotRatio(3, 12)).toBe(0.25);
    expect(episodeToSnapshotRatio(1, 3)).toBe(0.3333);
    expect(episodeToSnapshotRatio(0, 0)).toBeNull();
    expect(episodeToSnapshotRatio(2, 0)).toBeNull();
    expect(episodeToSnapshotRatio(Number.NaN, 5)).toBeNull();
  });

  it("round xử lý null/không hữu hạn", () => {
    expect(round(null)).toBeNull();
    expect(round(Number.NaN)).toBeNull();
    expect(round(1.2345, 2)).toBe(1.23);
    expect(round(1.2345, 4)).toBe(1.2345);
  });

  it("hằng số và quyết định hợp đồng đúng", () => {
    expect(ACCURACY_CONSISTENCY_VERSION).toBe("accuracy-consistency-v1");
    expect(LATE_THRESHOLDS_HOURS).toEqual([1, 6, 24]);
    expect(ENTRY_AWARE_REFERENCE_PATH).toBe("/api/track-record");
    expect(MAX_LOG_ROWS).toBe(500_000);
    expect(DIRECTIONAL_RULE).toContain("snapshot-weighted");
    expect(DIRECTIONAL_RULE).toContain("Wilson CI");
    expect(POPULATION_RULE).toContain("n_with_close");
    expect(POPULATION_RULE).toContain("n_directional");
    expect(ENTRY_AWARE_POPULATION_NOTE).toContain("không join gần đúng");
    expect(ENTRY_AWARE_POPULATION_NOTE).toContain("không tính delta");
    expect(CANDLE_ALIGNMENT_NOTE).toContain("không phải ngưỡng vận hành");
  });
});
