import {
  CAPPED_WARNING,
  GAP_ASSUMPTION_HOURS,
  GAP_BUCKETS,
  MAX_DAILY_SYMBOL_ROWS,
  MAX_LOG_ROWS,
  MAX_PREDICTION_QUALITY_DAYS,
  buildBasisFlags,
  clampPredictionQualityDays,
  classifyOutcomeStatus,
  gapBucketForSeconds,
  summarizeOutcomeCounts,
} from "@/lib/market/prediction-quality";

describe("NH-03A prediction quality — logic thuần", () => {
  it("phân loại outcome: có outcome được xét trước tuổi horizon", () => {
    // Chưa tới horizon, chưa có outcome → IMMATURE.
    expect(
      classifyOutcomeStatus({ hasOutcome: false, closePct: null, matured: false })
    ).toBe("IMMATURE");
    // Đã tới horizon, chưa có outcome → PENDING.
    expect(
      classifyOutcomeStatus({ hasOutcome: false, closePct: null, matured: true })
    ).toBe("PENDING");
    // Có outcome, close_pct null → INCOMPLETE, kể cả timestamp chưa tới horizon.
    expect(
      classifyOutcomeStatus({ hasOutcome: true, closePct: null, matured: false })
    ).toBe("INCOMPLETE");
    // Có outcome, close_pct khác null → RECORDED_UNVERIFIED (không gọi COMPLETE).
    expect(
      classifyOutcomeStatus({ hasOutcome: true, closePct: 1.2, matured: false })
    ).toBe("RECORDED_UNVERIFIED");
    // close_pct 0 là giá trị hợp lệ, không phải null.
    expect(
      classifyOutcomeStatus({ hasOutcome: true, closePct: 0, matured: true })
    ).toBe("RECORDED_UNVERIFIED");
    expect(
      classifyOutcomeStatus({ hasOutcome: true, closePct: undefined, matured: true })
    ).toBe("INCOMPLETE");
  });

  it("coverage: mẫu số là matured, row có outcome luôn là matured", () => {
    const summary = summarizeOutcomeCounts({
      noOutcomeImmature: 1,
      noOutcomeMatured: 1,
      outcomeCloseNull: 1,
      outcomeCloseValue: 2,
    });

    expect(summary).toEqual({
      total: 5,
      immature: 1,
      pending: 1,
      matured: 4,
      withOutcome: 3,
      recordedUnverified: 2,
      incomplete: 1,
      coverageRate: 0.75,
      closePctNullRate: 1 / 3,
    });
  });

  it("coverage: neutral nằm trong cùng mẫu số/tử số; mẫu số 0 → rate null", () => {
    const summary = summarizeOutcomeCounts({
      noOutcomeImmature: 0,
      noOutcomeMatured: 2,
      outcomeCloseNull: 0,
      outcomeCloseValue: 3,
    });
    expect(summary.matured).toBe(5);
    expect(summary.withOutcome).toBe(3);
    expect(summary.coverageRate).toBe(0.6);

    const empty = summarizeOutcomeCounts({
      noOutcomeImmature: 2,
      noOutcomeMatured: 0,
      outcomeCloseNull: 0,
      outcomeCloseValue: 0,
    });
    expect(empty.matured).toBe(0);
    expect(empty.coverageRate).toBeNull();
    expect(empty.closePctNullRate).toBeNull();
  });

  it("gap buckets không chồng lấn, phủ kín gap >= 0 và biên là [min, max)", () => {
    expect(GAP_BUCKETS[0].minSeconds).toBe(0);
    expect(GAP_BUCKETS[GAP_BUCKETS.length - 1].maxSeconds).toBeNull();
    for (let i = 0; i < GAP_BUCKETS.length - 1; i += 1) {
      expect(GAP_BUCKETS[i].maxSeconds).toBe(GAP_BUCKETS[i + 1].minSeconds);
    }

    expect(gapBucketForSeconds(0)?.key).toBe("lt-30m");
    expect(gapBucketForSeconds(1_799.9)?.key).toBe("lt-30m");
    expect(gapBucketForSeconds(1_800)?.key).toBe("30m-1h");
    expect(gapBucketForSeconds(3_600)?.key).toBe("1h-2h");
    expect(gapBucketForSeconds(7_200)?.key).toBe("2h-4h");
    expect(gapBucketForSeconds(259_200)?.key).toBe("gt-72h");
    expect(gapBucketForSeconds(-1)).toBeNull();
    expect(gapBucketForSeconds(Number.NaN)).toBeNull();

    // Mỗi biên chỉ thuộc đúng một bucket.
    for (const bucket of GAP_BUCKETS) {
      expect(gapBucketForSeconds(bucket.minSeconds)?.key).toBe(bucket.key);
      if (bucket.maxSeconds !== null) {
        const next = gapBucketForSeconds(bucket.maxSeconds);
        expect(next?.key).not.toBe(bucket.key);
      }
    }
  });

  it("danh sách G giả định đủ 7 mức và tăng dần", () => {
    expect(GAP_ASSUMPTION_HOURS).toEqual([1, 2, 4, 8, 12, 24, 72]);
  });

  it("kẹp days: mặc định 30, tối đa 90, tối thiểu 1", () => {
    expect(clampPredictionQualityDays(undefined)).toBe(30);
    expect(clampPredictionQualityDays("abc")).toBe(30);
    expect(clampPredictionQualityDays(0)).toBe(30);
    expect(clampPredictionQualityDays(-5)).toBe(30);
    expect(clampPredictionQualityDays(1)).toBe(1);
    expect(clampPredictionQualityDays(30)).toBe(30);
    expect(clampPredictionQualityDays(90)).toBe(90);
    expect(clampPredictionQualityDays(200)).toBe(MAX_PREDICTION_QUALITY_DAYS);
    expect(clampPredictionQualityDays("45.9")).toBe(45);
  });

  it("cờ capped/truncated: rowsScanned < rowsTotal → capped + cảnh báo", () => {
    expect(
      buildBasisFlags({ rowsTotal: 500_000, rowsScanned: 500_000, snapshotDetailTruncated: false })
    ).toEqual({ capped: false, truncated: false, basis: "full", warning: null });

    const capped = buildBasisFlags({
      rowsTotal: 500_001,
      rowsScanned: 500_000,
      snapshotDetailTruncated: false,
    });
    expect(capped).toEqual({
      capped: true,
      truncated: true,
      basis: "capped",
      warning: CAPPED_WARNING,
    });

    // Cắt danh sách chi tiết không làm tổng snapshot bị coi là capped.
    const detailOnly = buildBasisFlags({
      rowsTotal: 10,
      rowsScanned: 10,
      snapshotDetailTruncated: true,
    });
    expect(detailOnly).toEqual({
      capped: false,
      truncated: true,
      basis: "full",
      warning: null,
    });
  });

  it("hằng số giới hạn đúng hợp đồng", () => {
    expect(MAX_LOG_ROWS).toBe(500_000);
    expect(MAX_DAILY_SYMBOL_ROWS).toBe(5_000);
    expect(MAX_PREDICTION_QUALITY_DAYS).toBe(90);
    expect(CAPPED_WARNING).toContain("500.000 snapshot mới nhất");
  });
});
