// NH-03B — ACCURACY & CONSISTENCY (measurement-only).
//
// Phần thuần: định nghĩa kiểu dữ liệu, hằng số và helper mô tả cho báo cáo
// accuracy/consistency. Không đọc DB, không sửa prediction logic, không dùng
// Wilson CI, không tính episode accuracy, không đo lợi nhuận giao dịch.

import type { HorizonId } from "./ledger";
import type { GapBucket } from "./prediction-quality";

export const ACCURACY_CONSISTENCY_VERSION = "accuracy-consistency-v1";
export const DEFAULT_ACCURACY_CONSISTENCY_DAYS = 30;
export const MAX_ACCURACY_CONSISTENCY_DAYS = 90;

/** Ngưỡng excess delay để báo cáo độ nhạy (giờ). Không phải ngưỡng vận hành. */
export const LATE_THRESHOLDS_HOURS = [1, 6, 24] as const;

/** Tham chiếu track record hiện có — NH-03B không query/read model mới. */
export const ENTRY_AWARE_REFERENCE_PATH = "/api/track-record";

export const UNKNOWN_GROUP = "unknown";
export const TOP_LATE_SYMBOLS_LIMIT = 10;
export const TOP_DOMINANT_STREAMS_LIMIT = 10;

export function clampAccuracyConsistencyDays(
  raw: unknown,
  fallback = DEFAULT_ACCURACY_CONSISTENCY_DAYS
): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_ACCURACY_CONSISTENCY_DAYS, Math.max(1, Math.floor(value)));
}

/** Nhóm null/undefined/rỗng vào "unknown" thay vì gộp vào giá trị khác. */
export function normalizeGroupKey(value: string | null | undefined): string {
  if (value === null || value === undefined) return UNKNOWN_GROUP;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : UNKNOWN_GROUP;
}

/** Tỷ lệ win directional (%) theo snapshot; null khi mẫu số 0. */
export function directionalWinRatePct(
  wins: number,
  nDirectional: number
): number | null {
  if (!Number.isFinite(wins) || !Number.isFinite(nDirectional) || nDirectional <= 0) {
    return null;
  }
  return round((wins / nDirectional) * 100, 2);
}

/**
 * Tỷ lệ gom nhóm snapshot = episode / snapshot. Chỉ là tỷ lệ cấu trúc, KHÔNG
 * phải effective sample size và không chứng minh episode độc lập thống kê.
 */
export function episodeToSnapshotRatio(
  episodes: number,
  snapshots: number
): number | null {
  if (!Number.isFinite(episodes) || !Number.isFinite(snapshots) || snapshots <= 0) {
    return null;
  }
  return round(episodes / snapshots, 4);
}

export function round(value: number | null, digits = 2): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(digits));
}

export interface DirectionalGroupRow {
  horizon: HorizonId;
  key: string;
  nWithClose: number;
  nDirectional: number;
  wins: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  avgRelativePct: number | null;
  avgMfePct: number | null;
  avgMaePct: number | null;
}

export interface DirectionalBreakdown {
  byHorizonBias: DirectionalGroupRow[];
  byHorizonSide: DirectionalGroupRow[];
  byHorizonRegime: DirectionalGroupRow[];
  byHorizonEngine: DirectionalGroupRow[];
}

export interface LateCount {
  thresholdHours: number;
  excessSeconds: number;
  count: number;
}

export interface RecordedLatencyRow {
  horizon: HorizonId;
  n: number;
  minSeconds: number | null;
  medianSeconds: number | null;
  p95Seconds: number | null;
  maxSeconds: number | null;
  negativeCount: number;
  excessMinSeconds: number | null;
  excessMedianSeconds: number | null;
  excessP95Seconds: number | null;
  excessMaxSeconds: number | null;
  lateCounts: LateCount[];
}

export interface IncompleteLatencyRow {
  horizon: HorizonId;
  n: number;
  medianSeconds: number | null;
  p95Seconds: number | null;
  maxSeconds: number | null;
}

export interface OverduePendingRow {
  horizon: HorizonId;
  hours: number;
  n: number;
  medianOverdueSeconds: number | null;
  p95OverdueSeconds: number | null;
  maxOverdueSeconds: number | null;
}

export interface TopLateSymbolRow {
  symbol: string;
  horizon: HorizonId;
  n: number;
  medianLatencySeconds: number | null;
  medianExcessSeconds: number | null;
}

export interface RecordingActivityRow {
  day: string;
  outcomesRecorded: number;
  firstComputed: string | null;
  lastComputed: string | null;
}

export interface LatencySection {
  recordedUnverified: RecordedLatencyRow[];
  incomplete: IncompleteLatencyRow[];
  overduePending: OverduePendingRow[];
  topLateSymbols: TopLateSymbolRow[];
  recordingActivityByDay: RecordingActivityRow[];
}

export interface EpisodeSensitivityRow {
  gapHours: number;
  snapshotsInWindow: number;
  episodesTouchingWindow: number;
  episodesStartedInWindow: number;
  episodesStartedBeforeWindow: number;
  episodeToSnapshotRatio: number | null;
}

export interface DominantStreamRow {
  symbol: string;
  side: string;
  n: number;
  sharePct: number | null;
}

export interface PseudoReplicationGapBucket extends GapBucket {
  count: number;
}

export interface PseudoReplicationSection {
  snapshots: number;
  episodesByG: EpisodeSensitivityRow[];
  dominantStreams: DominantStreamRow[];
  gapDistribution: {
    n: number;
    minSeconds: number | null;
    medianSeconds: number | null;
    p95Seconds: number | null;
    maxSeconds: number | null;
    boundaryRowsUsed: number;
    buckets: PseudoReplicationGapBucket[];
  };
}

export interface DirectionalSummaryRow {
  horizon: HorizonId;
  nWithClose: number;
  nDirectional: number;
  wins: number;
}

export interface EntryAwareReference {
  path: string;
  note: string;
}

export interface DirectionalVsEntryAwareSection {
  directionalSummary: DirectionalSummaryRow[];
  entryAwareReference: EntryAwareReference;
  populationNote: string;
}

export interface AccuracyConsistencyWindow {
  days: number;
  since: string;
  until: string;
  rowsTotal: number;
  rowsScanned: number;
  capped: boolean;
  boundaryRows: number;
  basis: "full" | "capped";
}

export interface AccuracyConsistencyPayload {
  version: string;
  generatedAt: string;
  basis: "full" | "capped";
  capped: boolean;
  truncated: boolean;
  warning: string | null;
  window: AccuracyConsistencyWindow;
  definitions: {
    directionalRule: string;
    populationRule: string;
    lateThresholdsHours: readonly number[];
    candleAlignmentNote: string;
    latencyRule: string;
    overdueRule: string;
    episodeRule: string;
    boundaryRule: string;
    referenceRule: string;
  };
  directional: DirectionalBreakdown;
  latency: LatencySection;
  pseudoReplication: PseudoReplicationSection;
  directionalVsEntryAware: DirectionalVsEntryAwareSection;
  limitations: string[];
}

export const DIRECTIONAL_RULE =
  "Directional win rate = wins / n_directional (chỉ snapshot có win khác null). Đây là snapshot-weighted descriptive metric, không phải independent prediction accuracy, không phải lợi nhuận giao dịch, không có Wilson CI.";

export const POPULATION_RULE =
  "avg_return_pct dùng mẫu số n_with_close (mọi row có close_pct, kể cả neutral). directional_win_rate dùng mẫu số n_directional (win khác null, loại neutral). Hai metric có thể dùng hai mẫu số khác nhau.";

export const CANDLE_ALIGNMENT_NOTE =
  "Ngưỡng 1h/6h/24h chỉ là sensitivity buckets cho excess delay, không phải ngưỡng vận hành. Mốc 1h có thể bị ảnh hưởng bởi căn chỉnh nến 1h và thời điểm snapshot; không mặc định outcome vượt quá 1h là lỗi scheduler.";

export const ENTRY_AWARE_POPULATION_NOTE =
  "Directional lấy từ radar_bias_log + radar_bias_outcome (mọi snapshot). Entry-aware chỉ tham chiếu track record hiện có (population có setup). Hai nguồn khác population; không join gần đúng, không tính delta và không so sánh trực tiếp trên cùng mẫu.";

export const ENTRY_AWARE_REFERENCE_NOTE =
  "Tham chiếu only: NH-03B không query/read model mới cho track record và không trả entry-aware summary mới. Trong track record hiện có, backtestExitR là gross R; exitRNet tính tại thời điểm đọc bằng computeNetR; entryFilled=null là unknown, không tự tính là unfilled.";
