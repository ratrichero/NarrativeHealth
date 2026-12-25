// NH-03A — PREDICTION DATA QUALITY (measurement-only).
//
// Phần thuần: định nghĩa trạng thái outcome, chuyển counts → status/coverage,
// bucket gap, danh sách G giả định và cờ capped/truncated. Không đọc DB, không
// sửa prediction logic, không dùng Wilson CI, không tính accuracy.

import type { HorizonId } from "./ledger";

export const PREDICTION_QUALITY_VERSION = "prediction-quality-v1";
export const DEFAULT_PREDICTION_QUALITY_DAYS = 30;
export const MAX_PREDICTION_QUALITY_DAYS = 90;
/** Trần row đầu vào cho phần tính toán (chọn đúng N row mới nhất theo logged_at, id). */
export const MAX_LOG_ROWS = 500_000;
/** Trần danh sách chi tiết theo ngày × symbol × side. Không cắt tổng snapshot. */
export const MAX_DAILY_SYMBOL_ROWS = 5_000;
export const CAPPED_WARNING =
  "Kết quả sử dụng tối đa 500.000 snapshot mới nhất; dữ liệu cũ hơn có thể không được tính.";

export function clampPredictionQualityDays(
  raw: unknown,
  fallback = DEFAULT_PREDICTION_QUALITY_DAYS
): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_PREDICTION_QUALITY_DAYS, Math.max(1, Math.floor(value)));
}

export type OutcomeStatus =
  | "IMMATURE"
  | "PENDING"
  | "RECORDED_UNVERIFIED"
  | "INCOMPLETE";

export interface OutcomeStatusRule {
  status: OutcomeStatus;
  rule: string;
}

export const OUTCOME_STATUS_RULES: readonly OutcomeStatusRule[] = [
  {
    status: "IMMATURE",
    rule: "Không có outcome và chưa tới horizon.",
  },
  {
    status: "PENDING",
    rule: "Không có outcome và đã tới horizon.",
  },
  {
    status: "RECORDED_UNVERIFIED",
    rule: "Có outcome, close_pct khác null. Chưa xác minh đủ nến nên không gọi là COMPLETE.",
  },
  {
    status: "INCOMPLETE",
    rule: "Có outcome, close_pct null.",
  },
];

export const ERROR_STATUS_NOTE =
  "ERROR không suy ra được từ dữ liệu hiện có; không gán cho row nào.";

/**
 * Phân loại một prediction × horizon. Outcome luôn được xét trước tuổi horizon:
 * row đã có outcome không bao giờ bị gọi là IMMATURE/PENDING vì timestamp.
 */
export function classifyOutcomeStatus(input: {
  hasOutcome: boolean;
  closePct: number | null | undefined;
  matured: boolean;
}): OutcomeStatus {
  if (input.hasOutcome) {
    return input.closePct === null || input.closePct === undefined
      ? "INCOMPLETE"
      : "RECORDED_UNVERIFIED";
  }
  return input.matured ? "PENDING" : "IMMATURE";
}

/** Bốn nhóm đếm từ SQL; chúng phủ kín mọi row × horizon, không chồng lấn. */
export interface OutcomeConditionCounts {
  /** Không có outcome, chưa tới horizon. */
  noOutcomeImmature: number;
  /** Không có outcome, đã tới horizon. */
  noOutcomeMatured: number;
  /** Có outcome, close_pct null. */
  outcomeCloseNull: number;
  /** Có outcome, close_pct khác null. */
  outcomeCloseValue: number;
}

export interface OutcomeStatusSummary {
  total: number;
  immature: number;
  pending: number;
  matured: number;
  withOutcome: number;
  recordedUnverified: number;
  incomplete: number;
  /** withOutcome / matured; null khi matured = 0. Tỷ lệ 0..1. */
  coverageRate: number | null;
  /** incomplete / withOutcome; null khi withOutcome = 0. Tỷ lệ 0..1. */
  closePctNullRate: number | null;
}

function countOf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * Gộp counts thành trạng thái + coverage. Mẫu số coverage là số prediction đã
 * trưởng thành: `noOutcomeMatured + outcomeCloseNull + outcomeCloseValue`.
 * Row có outcome luôn được tính là đã trưởng thành (phân loại outcome trước).
 */
export function summarizeOutcomeCounts(counts: OutcomeConditionCounts): OutcomeStatusSummary {
  const noOutcomeImmature = countOf(counts.noOutcomeImmature);
  const noOutcomeMatured = countOf(counts.noOutcomeMatured);
  const outcomeCloseNull = countOf(counts.outcomeCloseNull);
  const outcomeCloseValue = countOf(counts.outcomeCloseValue);

  const withOutcome = outcomeCloseNull + outcomeCloseValue;
  const matured = noOutcomeMatured + withOutcome;
  const total = noOutcomeImmature + matured;

  return {
    total,
    immature: noOutcomeImmature,
    pending: noOutcomeMatured,
    matured,
    withOutcome,
    recordedUnverified: outcomeCloseValue,
    incomplete: outcomeCloseNull,
    coverageRate: matured > 0 ? withOutcome / matured : null,
    closePctNullRate: withOutcome > 0 ? outcomeCloseNull / withOutcome : null,
  };
}

export interface GapBucket {
  key: string;
  label: string;
  /** Bao gồm. */
  minSeconds: number;
  /** Không bao gồm; null = không có cận trên. */
  maxSeconds: number | null;
}

/**
 * Các bucket gap không chồng lấn, phủ kín mọi gap >= 0. Biên là [min, max).
 */
export const GAP_BUCKETS: readonly GapBucket[] = [
  { key: "lt-30m", label: "< 30 phút", minSeconds: 0, maxSeconds: 1_800 },
  { key: "30m-1h", label: "30 phút – 1 giờ", minSeconds: 1_800, maxSeconds: 3_600 },
  { key: "1h-2h", label: "1 – 2 giờ", minSeconds: 3_600, maxSeconds: 7_200 },
  { key: "2h-4h", label: "2 – 4 giờ", minSeconds: 7_200, maxSeconds: 14_400 },
  { key: "4h-8h", label: "4 – 8 giờ", minSeconds: 14_400, maxSeconds: 28_800 },
  { key: "8h-24h", label: "8 – 24 giờ", minSeconds: 28_800, maxSeconds: 86_400 },
  { key: "24h-72h", label: "24 – 72 giờ", minSeconds: 86_400, maxSeconds: 259_200 },
  { key: "gt-72h", label: "> 72 giờ", minSeconds: 259_200, maxSeconds: null },
];

export function gapBucketForSeconds(seconds: number): GapBucket | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return (
    GAP_BUCKETS.find(
      (bucket) =>
        seconds >= bucket.minSeconds &&
        (bucket.maxSeconds === null || seconds < bucket.maxSeconds)
    ) ?? null
  );
}

/** Các ngưỡng G giả định cho phân tích độ nhạy. Chưa chốt G chính thức. */
export const GAP_ASSUMPTION_HOURS = [1, 2, 4, 8, 12, 24, 72] as const;

export type PredictionQualityBasis = "full" | "capped";

export interface PredictionQualityWindow {
  days: number;
  since: string;
  until: string;
  /** Tổng số row trong cửa sổ yêu cầu. */
  rowsTotal: number;
  /** Số row thực sự được phân tích. */
  rowsScanned: number;
  capped: boolean;
  basis: PredictionQualityBasis;
}

export interface BasisFlags {
  capped: boolean;
  truncated: boolean;
  basis: PredictionQualityBasis;
  warning: string | null;
}

export function buildBasisFlags(input: {
  rowsTotal: number;
  rowsScanned: number;
  snapshotDetailTruncated: boolean;
}): BasisFlags {
  const rowsTotal = countOf(input.rowsTotal);
  const rowsScanned = countOf(input.rowsScanned);
  const capped = rowsTotal > rowsScanned;
  return {
    capped,
    truncated: capped || input.snapshotDetailTruncated,
    basis: capped ? "capped" : "full",
    warning: capped ? CAPPED_WARNING : null,
  };
}

export interface PredictionQualityCoverageHorizon extends OutcomeStatusSummary {
  horizon: HorizonId;
  hours: number;
}

export interface PredictionQualityLatencyHorizon {
  horizon: HorizonId;
  n: number;
  minSeconds: number | null;
  medianSeconds: number | null;
  p95Seconds: number | null;
  maxSeconds: number | null;
  negativeCount: number;
}

export interface PredictionQualityGapBucket extends GapBucket {
  count: number;
}

export interface PredictionQualityGaps {
  n: number;
  minSeconds: number | null;
  medianSeconds: number | null;
  p95Seconds: number | null;
  maxSeconds: number | null;
  /** Số stream có row biên trước cửa sổ được dùng để tính gap/episode. */
  boundaryRowsUsed: number;
  buckets: PredictionQualityGapBucket[];
}

export interface PredictionQualityEpisodeRow {
  gapHours: number;
  snapshotsInWindow: number;
  episodesTouchingWindow: number;
  episodesStartedInWindow: number;
  /** Episode được quan sát tiếp nối từ row biên; không biết thời điểm bắt đầu thật. */
  episodesStartedBeforeWindow: number;
  avgSnapshotsPerEpisode: number | null;
}

export interface PredictionQualitySnapshots {
  totalRows: number;
  bySide: Array<{ side: string; count: number }>;
  byDaySide: Array<{ day: string; side: string; count: number }>;
  byDaySymbolSide: {
    rows: Array<{ day: string; symbol: string; side: string; count: number }>;
    limit: number;
    truncated: boolean;
  };
}

export interface PredictionQualityPayload {
  version: string;
  generatedAt: string;
  basis: PredictionQualityBasis;
  capped: boolean;
  truncated: boolean;
  warning: string | null;
  window: PredictionQualityWindow;
  definitions: {
    horizonHours: Record<string, number>;
    outcomeStatuses: readonly OutcomeStatusRule[];
    errorStatus: { status: "ERROR"; derivable: false; count: null; note: string };
    coverageRule: string;
    neutralRule: string;
    gapBuckets: readonly GapBucket[];
    gapAssumptionHours: readonly number[];
    episodeRule: string;
    boundaryRule: string;
  };
  snapshots: PredictionQualitySnapshots;
  coverage: {
    horizons: PredictionQualityCoverageHorizon[];
    error: { derivable: false; count: null; note: string };
  };
  latency: { horizons: PredictionQualityLatencyHorizon[] };
  gaps: PredictionQualityGaps;
  episodeSensitivity: {
    note: string;
    rows: PredictionQualityEpisodeRow[];
  };
  limitations: string[];
}
