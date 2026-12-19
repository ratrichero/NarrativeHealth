// RADAR-COHORT: nhịp + khoá của job cohort/ledger/alert (pure, không cần DB).
import {
  COHORT_DUE_TOLERANCE_MS,
  COHORT_TICK_GRACE_MS,
  DEFAULT_COHORT_INTERVAL_MINUTES,
  MAX_COHORT_INTERVAL_MINUTES,
  MIN_COHORT_LEASE_MINUTES,
  cohortIntervalMinutes,
  cohortLeaseMs,
  cohortSettledLeaseMs,
  cohortTickGraceMs,
} from "@/lib/market/track-record";

jest.mock("@/db", () => ({ db: { execute: jest.fn() } }));

describe("cohort schedule", () => {
  it("dùng nhịp mặc định khi giá trị thiếu hoặc hỏng", () => {
    expect(cohortIntervalMinutes(undefined)).toBe(DEFAULT_COHORT_INTERVAL_MINUTES);
    expect(cohortIntervalMinutes(null)).toBe(DEFAULT_COHORT_INTERVAL_MINUTES);
    expect(cohortIntervalMinutes("abc")).toBe(DEFAULT_COHORT_INTERVAL_MINUTES);
    expect(cohortIntervalMinutes(-5)).toBe(DEFAULT_COHORT_INTERVAL_MINUTES);
    expect(cohortIntervalMinutes(Number.NaN)).toBe(DEFAULT_COHORT_INTERVAL_MINUTES);
  });

  it("giữ 0 = tắt job thay vì rơi về mặc định", () => {
    expect(cohortIntervalMinutes(0)).toBe(0);
    expect(cohortIntervalMinutes("0")).toBe(0);
  });

  it("ép số nguyên và kẹp trần 1440 phút", () => {
    expect(cohortIntervalMinutes("15")).toBe(15);
    expect(cohortIntervalMinutes(12.9)).toBe(12);
    expect(cohortIntervalMinutes(99_999)).toBe(MAX_COHORT_INTERVAL_MINUTES);
  });

  it("khoá giữ ít nhất 10 phút và đúng bằng nhịp khi nhịp dài hơn", () => {
    expect(cohortLeaseMs(1)).toBe(MIN_COHORT_LEASE_MINUTES * 60_000);
    expect(cohortLeaseMs(0)).toBe(MIN_COHORT_LEASE_MINUTES * 60_000);
    expect(cohortLeaseMs(30)).toBe(30 * 60_000);
    expect(cohortLeaseMs(120)).toBe(120 * 60_000);
    expect(COHORT_DUE_TOLERANCE_MS).toBeLessThan(MIN_COHORT_LEASE_MINUTES * 60_000);
  });

  it("sau khi chạy xong, khoá được rút ngắn để tick 30 phút kế tiếp không bị bỏ lượt", () => {
    // Nhịp 30 phút: khoá ban đầu 30 phút, sau khi xong còn 25 phút (grace 5 phút).
    const lease = cohortLeaseMs(30);
    expect(cohortTickGraceMs(lease)).toBe(COHORT_TICK_GRACE_MS);
    expect(cohortSettledLeaseMs(lease)).toBe(25 * 60_000);
    // Tick kế tiếp đúng 30 phút sau khi bắt đầu: hết hạn khoá (kể cả khi
    // lượt trước bắt đầu trễ tới 5 phút, tức tick tới sớm 5 phút).
    const startedAt = 1_000_000;
    const nextTickEarly = startedAt + 25 * 60_000;
    expect(nextTickEarly + COHORT_DUE_TOLERANCE_MS).toBeGreaterThanOrEqual(
      startedAt + cohortSettledLeaseMs(lease)
    );
    // Trong cùng tick, instance thứ hai tới sau vài giây vẫn bị chặn.
    expect(startedAt + 5_000).toBeLessThan(startedAt + cohortSettledLeaseMs(lease));
  });

  it("grace tick kẹp 5 phút và không quá 20% thời hạn khoá (nhịp ngắn vẫn chạy đúng nhịp)", () => {
    expect(cohortTickGraceMs(cohortLeaseMs(30))).toBe(5 * 60_000);
    expect(cohortTickGraceMs(cohortLeaseMs(120))).toBe(5 * 60_000);
    // Sàn 10 phút → grace 2 phút, còn 8 phút (nhỏ hơn nhịp tick 10 phút).
    expect(cohortTickGraceMs(cohortLeaseMs(0))).toBe(2 * 60_000);
    expect(cohortSettledLeaseMs(cohortLeaseMs(0))).toBe(8 * 60_000);
    // Fast lane khoá 3 phút → grace 36 giây, còn 2 phút 24 giây.
    const fastLease = 3 * 60_000;
    expect(cohortTickGraceMs(fastLease)).toBe(Math.floor(fastLease * 0.2));
    expect(cohortSettledLeaseMs(fastLease)).toBeLessThan(fastLease);
    expect(cohortSettledLeaseMs(0)).toBe(0);
  });
});
