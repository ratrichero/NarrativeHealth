// NH-03A — đọc `radar_bias_log` + `radar_bias_outcome` (chỉ SELECT) để đo chất
// lượng dữ liệu prediction. Mọi gộp nhóm/chênh lệch chạy trong SQL; Node chỉ
// nhận kết quả gộp. Không ghi DB, không sửa outcome, không dùng Wilson CI.

import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { HORIZONS } from "./ledger";
import {
  CAPPED_WARNING,
  ERROR_STATUS_NOTE,
  GAP_ASSUMPTION_HOURS,
  GAP_BUCKETS,
  MAX_DAILY_SYMBOL_ROWS,
  MAX_LOG_ROWS,
  OUTCOME_STATUS_RULES,
  PREDICTION_QUALITY_VERSION,
  buildBasisFlags,
  clampPredictionQualityDays,
  classifyOutcomeStatus,
  gapBucketForSeconds,
  summarizeOutcomeCounts,
  type PredictionQualityCoverageHorizon,
  type PredictionQualityEpisodeRow,
  type PredictionQualityGaps,
  type PredictionQualityLatencyHorizon,
  type PredictionQualityPayload,
} from "./prediction-quality";

export interface PredictionQualityReadOptions {
  days?: unknown;
  now?: number;
  /** Chỉ dùng cho test: hạ trần row để kiểm tra cờ capped mà không cần 500k row. */
  maxLogRows?: number;
  /** Chỉ dùng cho test: hạ trần danh sách chi tiết ngày × symbol × side. */
  maxDailySymbolRows?: number;
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function intOf(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
}

function round(value: number | null, digits = 2): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(digits));
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

interface CutoffKey {
  id: string;
  loggedAt: Date;
}

interface CoverageLatencyRow {
  horizon: string;
  hours: number | string;
  no_outcome_immature: number | string;
  no_outcome_matured: number | string;
  outcome_close_null: number | string;
  outcome_close_value: number | string;
  latency_n: number | string;
  min_seconds: number | string | null;
  median_seconds: number | string | null;
  p95_seconds: number | string | null;
  max_seconds: number | string | null;
  negative_count: number | string;
}

interface SnapshotSideRow {
  side: string;
  count: number | string;
}

interface SnapshotDaySideRow {
  day: string;
  side: string;
  count: number | string;
}

interface SnapshotDetailRow {
  day: string;
  symbol: string;
  side: string;
  count: number | string;
}

interface GapSummaryRow {
  n: number | string;
  min_seconds: number | string | null;
  median_seconds: number | string | null;
  p95_seconds: number | string | null;
  max_seconds: number | string | null;
  boundary_rows: number | string;
  [key: string]: unknown;
}

interface EpisodeRow {
  gap_hours: number | string;
  snapshots_in_window: number | string;
  episodes_touching_window: number | string;
  episodes_started_in_window: number | string;
  episodes_started_before_window: number | string;
}

/**
 * Đọc báo cáo chất lượng dữ liệu prediction. Chỉ SELECT. Throw khi DB lỗi để
 * route admin trả 500 thay vì một bảng rỗng trông như "không có dữ liệu".
 */
export async function readPredictionQuality(
  options: PredictionQualityReadOptions = {}
): Promise<PredictionQualityPayload> {
  const days = clampPredictionQualityDays(options.days);
  const now = options.now ?? Date.now();
  const until = new Date(now);
  const since = new Date(now - days * 86_400_000);
  const maxLogRows = Math.max(
    1,
    Math.floor(options.maxLogRows ?? MAX_LOG_ROWS)
  );
  const maxDailySymbolRows = Math.max(
    1,
    Math.floor(options.maxDailySymbolRows ?? MAX_DAILY_SYMBOL_ROWS)
  );

  // COUNT trước khi cắt: chi phí quét index vẫn có, nhưng nó chỉ dùng để biết
  // tập dữ liệu có bị cắt hay không. MAX_LOG_ROWS giới hạn input tính toán.
  const countResult = await db.execute(sql`
    SELECT count(*)::int AS total
    FROM radar_bias_log
    WHERE logged_at >= ${since}
      AND logged_at <= ${until}
  `);
  const rowsTotal = intOf(rowsOf(countResult)[0]?.total);

  // Chọn đúng maxLogRows row theo thứ tự ổn định (logged_at DESC, id DESC).
  // Row cuối được chọn là mốc khóa (logged_at, id); mọi query dùng cùng mốc này,
  // kể cả row cùng timestamp, nên tập phân tích luôn đúng bằng maxLogRows.
  let cutoff: CutoffKey | null = null;
  if (rowsTotal > maxLogRows) {
    const cutoffResult = await db.execute(sql`
      SELECT id::text AS id, logged_at
      FROM radar_bias_log
      WHERE logged_at >= ${since}
        AND logged_at <= ${until}
      ORDER BY logged_at DESC, id DESC
      OFFSET ${maxLogRows - 1}
      LIMIT 1
    `);
    const row = rowsOf(cutoffResult)[0];
    if (row) {
      cutoff = {
        id: String(row.id),
        loggedAt: row.logged_at instanceof Date ? row.logged_at : new Date(String(row.logged_at)),
      };
    }
  }

  // Tập row phân tích: cùng một điều kiện khóa cho mọi thống kê. Nếu bị cắt,
  // dùng so sánh bộ (logged_at, id) >= mốc khóa, không chỉ dựa vào timestamp.
  const selectedWhere: SQL = cutoff
    ? sql`l.logged_at >= ${since}
          AND l.logged_at <= ${until}
          AND (l.logged_at, l.id) >= (${cutoff.loggedAt}::timestamptz, ${cutoff.id}::bigint)`
    : sql`l.logged_at >= ${since}
          AND l.logged_at <= ${until}`;

  // Row biên: row gần nhất TRƯỚC tập phân tích cho mỗi stream (symbol, side).
  const boundaryWhere: SQL = cutoff
    ? sql`(l.logged_at, l.id) < (${cutoff.loggedAt}::timestamptz, ${cutoff.id}::bigint)`
    : sql`l.logged_at < ${since}`;

  const baseCte = sql`
    WITH base AS MATERIALIZED (
      SELECT l.id, l.logged_at, l.symbol, l.side, l.bias
      FROM radar_bias_log l
      WHERE ${selectedWhere}
    )
  `;

  const streamsAndBoundary = sql`
    streams AS (
      SELECT DISTINCT symbol, side FROM base
    ),
    boundary AS (
      SELECT DISTINCT ON (l.symbol, l.side)
             l.symbol, l.side, l.logged_at, l.bias, l.id
      FROM radar_bias_log l
      JOIN streams s ON s.symbol = l.symbol AND s.side = l.side
      WHERE ${boundaryWhere}
      ORDER BY l.symbol, l.side, l.logged_at DESC, l.id DESC
    )
  `;

  const horizonValues = sql.join(
    HORIZONS.map((horizon) => sql`(${horizon.id}::text, ${horizon.hours}::int)`),
    sql`, `
  );

  const bucketSelects = sql.join(
    GAP_BUCKETS.map((bucket, index) => {
      const upper =
        bucket.maxSeconds === null ? sql`true` : sql`gap_seconds < ${bucket.maxSeconds}::float8`;
      return sql`
        count(*) FILTER (
          WHERE gap_seconds >= ${bucket.minSeconds}::float8 AND ${upper}
        )::int AS ${sql.raw(`bucket_${index}`)}
      `;
    }),
    sql`, `
  );

  const gValues = sql.join(
    GAP_ASSUMPTION_HOURS.map((hours) => sql`(${hours}::float8)`),
    sql`, `
  );

  const [
    sideResult,
    daySideResult,
    detailResult,
    coverageLatencyResult,
    gapResult,
    episodeResult,
  ] = await Promise.all([
    db.execute(sql`
      ${baseCte}
      SELECT side, count(*)::int AS count
      FROM base
      GROUP BY side
      ORDER BY side
    `),
    db.execute(sql`
      ${baseCte}
      SELECT to_char(logged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
             side,
             count(*)::int AS count
      FROM base
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
    db.execute(sql`
      ${baseCte}
      SELECT to_char(logged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
             symbol,
             side,
             count(*)::int AS count
      FROM base
      GROUP BY 1, 2, 3
      ORDER BY day DESC, count DESC, symbol ASC, side ASC
      LIMIT ${maxDailySymbolRows + 1}
    `),
    db.execute(sql`
      ${baseCte},
      horizons(horizon, hours) AS (
        VALUES ${horizonValues}
      )
      SELECT h.horizon,
             h.hours,
             count(*) FILTER (
               WHERE o.log_id IS NULL
                 AND b.logged_at > ${until}::timestamptz - make_interval(hours => h.hours)
             )::int AS no_outcome_immature,
             count(*) FILTER (
               WHERE o.log_id IS NULL
                 AND b.logged_at <= ${until}::timestamptz - make_interval(hours => h.hours)
             )::int AS no_outcome_matured,
             count(*) FILTER (
               WHERE o.log_id IS NOT NULL AND o.close_pct IS NULL
             )::int AS outcome_close_null,
             count(*) FILTER (
               WHERE o.log_id IS NOT NULL AND o.close_pct IS NOT NULL
             )::int AS outcome_close_value,
             count(o.log_id)::int AS latency_n,
             min(
               CASE WHEN o.log_id IS NOT NULL
                 THEN extract(epoch FROM (o.computed_at - b.logged_at))
               END
             )::float8 AS min_seconds,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY CASE WHEN o.log_id IS NOT NULL
                 THEN extract(epoch FROM (o.computed_at - b.logged_at))
               END
             )::float8 AS median_seconds,
             percentile_cont(0.95) WITHIN GROUP (
               ORDER BY CASE WHEN o.log_id IS NOT NULL
                 THEN extract(epoch FROM (o.computed_at - b.logged_at))
               END
             )::float8 AS p95_seconds,
             max(
               CASE WHEN o.log_id IS NOT NULL
                 THEN extract(epoch FROM (o.computed_at - b.logged_at))
               END
             )::float8 AS max_seconds,
             count(*) FILTER (
               WHERE o.log_id IS NOT NULL AND o.computed_at < b.logged_at
             )::int AS negative_count
      FROM horizons h
      CROSS JOIN base b
      LEFT JOIN radar_bias_outcome o
        ON o.log_id = b.id AND o.horizon = h.horizon
      GROUP BY h.horizon, h.hours
      ORDER BY h.hours
    `),
    db.execute(sql`
      ${baseCte},
      ${streamsAndBoundary},
      seq AS (
        SELECT symbol, side, logged_at, bias, id, true AS in_window FROM base
        UNION ALL
        SELECT symbol, side, logged_at, bias, id, false AS in_window FROM boundary
      ),
      ordered AS (
        SELECT symbol, side, logged_at, bias, id, in_window,
               lag(logged_at) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_at
        FROM seq
      ),
      gaps AS (
        SELECT extract(epoch FROM (logged_at - prev_at))::float8 AS gap_seconds
        FROM ordered
        WHERE in_window AND prev_at IS NOT NULL
      )
      SELECT count(*)::int AS n,
             min(gap_seconds)::float8 AS min_seconds,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY gap_seconds)::float8 AS median_seconds,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY gap_seconds)::float8 AS p95_seconds,
             max(gap_seconds)::float8 AS max_seconds,
             (SELECT count(*)::int FROM boundary) AS boundary_rows,
             ${bucketSelects}
      FROM gaps
    `),
    db.execute(sql`
      ${baseCte},
      ${streamsAndBoundary},
      seq AS (
        SELECT symbol, side, logged_at, bias, id, true AS in_window FROM base
        UNION ALL
        SELECT symbol, side, logged_at, bias, id, false AS in_window FROM boundary
      ),
      ordered AS (
        SELECT symbol, side, logged_at, bias, id, in_window,
               lag(logged_at) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_at,
               lag(bias) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_bias
        FROM seq
      ),
      gvals AS (
        SELECT gap_hours FROM (VALUES ${gValues}) AS v(gap_hours)
      ),
      marked AS (
        SELECT o.symbol, o.side, o.logged_at, o.id, o.in_window, g.gap_hours,
               CASE
                 WHEN o.prev_at IS NULL
                   OR o.prev_bias IS DISTINCT FROM o.bias
                   OR extract(epoch FROM (o.logged_at - o.prev_at)) > g.gap_hours * 3600
                 THEN 1
                 ELSE 0
               END AS is_start
        FROM ordered o
        CROSS JOIN gvals g
      ),
      numbered AS (
        SELECT symbol, side, in_window, is_start, gap_hours, logged_at, id,
               sum(is_start) OVER (
                 PARTITION BY symbol, side, gap_hours ORDER BY logged_at, id
               ) AS episode_no
        FROM marked
      ),
      ep AS (
        SELECT gap_hours, symbol, side, episode_no,
               count(*) FILTER (WHERE in_window)::int AS snapshots_in_window,
               min(
                 CASE WHEN is_start = 1
                   THEN CASE WHEN in_window THEN 0 ELSE 1 END
                 END
               ) AS start_before_window,
               max(CASE WHEN in_window THEN 1 ELSE 0 END) AS touches_window
        FROM numbered
        GROUP BY gap_hours, symbol, side, episode_no
      )
      SELECT gap_hours::float8 AS gap_hours,
             sum(snapshots_in_window)::int AS snapshots_in_window,
             count(*) FILTER (WHERE touches_window = 1)::int AS episodes_touching_window,
             count(*) FILTER (
               WHERE touches_window = 1 AND start_before_window = 0
             )::int AS episodes_started_in_window,
             count(*) FILTER (
               WHERE touches_window = 1 AND start_before_window = 1
             )::int AS episodes_started_before_window
      FROM ep
      GROUP BY gap_hours
      ORDER BY gap_hours
    `),
  ]);

  const bySide = (rowsOf(sideResult) as unknown as SnapshotSideRow[]).map((row) => ({
    side: String(row.side),
    count: intOf(row.count),
  }));
  const rowsScanned = bySide.reduce((sum, entry) => sum + entry.count, 0);

  const byDaySide = (rowsOf(daySideResult) as unknown as SnapshotDaySideRow[]).map((row) => ({
    day: String(row.day),
    side: String(row.side),
    count: intOf(row.count),
  }));

  const detailRaw = (rowsOf(detailResult) as unknown as SnapshotDetailRow[]).map((row) => ({
    day: String(row.day),
    symbol: String(row.symbol),
    side: String(row.side),
    count: intOf(row.count),
  }));
  const detailTruncated = detailRaw.length > maxDailySymbolRows;
  const detailRows = detailTruncated ? detailRaw.slice(0, maxDailySymbolRows) : detailRaw;

  const flags = buildBasisFlags({ rowsTotal, rowsScanned, snapshotDetailTruncated: detailTruncated });

  const coverageRows = rowsOf(coverageLatencyResult) as unknown as CoverageLatencyRow[];
  const coverageByHorizon = new Map(coverageRows.map((row) => [String(row.horizon), row]));

  const coverageHorizons: PredictionQualityCoverageHorizon[] = [];
  const latencyHorizons: PredictionQualityLatencyHorizon[] = [];

  for (const horizon of HORIZONS) {
    const row = coverageByHorizon.get(horizon.id);
    const summary = summarizeOutcomeCounts({
      noOutcomeImmature: intOf(row?.no_outcome_immature),
      noOutcomeMatured: intOf(row?.no_outcome_matured),
      outcomeCloseNull: intOf(row?.outcome_close_null),
      outcomeCloseValue: intOf(row?.outcome_close_value),
    });

    // Giữ ràng buộc: outcome luôn được phân loại trước tuổi horizon. Bốn nhóm
    // SQL đã tách theo outcome trước; hàm dưới chỉ kiểm tra tính nhất quán.
    if (summary.withOutcome > 0) {
      const probe = classifyOutcomeStatus({
        hasOutcome: true,
        closePct: summary.incomplete > 0 ? null : 0,
        matured: false,
      });
      if (probe === "IMMATURE" || probe === "PENDING") {
        throw new Error("Phân loại outcome sai thứ tự ưu tiên.");
      }
    }

    coverageHorizons.push({
      horizon: horizon.id,
      hours: horizon.hours,
      ...summary,
      coverageRate: round(summary.coverageRate, 4),
      closePctNullRate: round(summary.closePctNullRate, 4),
    });

    latencyHorizons.push({
      horizon: horizon.id,
      n: intOf(row?.latency_n),
      minSeconds: round(numberOrNull(row?.min_seconds)),
      medianSeconds: round(numberOrNull(row?.median_seconds)),
      p95Seconds: round(numberOrNull(row?.p95_seconds)),
      maxSeconds: round(numberOrNull(row?.max_seconds)),
      negativeCount: intOf(row?.negative_count),
    });
  }

  const gapRow = (rowsOf(gapResult)[0] ?? {}) as unknown as GapSummaryRow;
  const gaps: PredictionQualityGaps = {
    n: intOf(gapRow.n),
    minSeconds: round(numberOrNull(gapRow.min_seconds)),
    medianSeconds: round(numberOrNull(gapRow.median_seconds)),
    p95Seconds: round(numberOrNull(gapRow.p95_seconds)),
    maxSeconds: round(numberOrNull(gapRow.max_seconds)),
    boundaryRowsUsed: intOf(gapRow.boundary_rows),
    buckets: GAP_BUCKETS.map((bucket, index) => ({
      ...bucket,
      count: intOf(gapRow[`bucket_${index}`]),
    })),
  };

  const episodeByHours = new Map(
    (rowsOf(episodeResult) as unknown as EpisodeRow[]).map((row) => [
      Number(row.gap_hours),
      row,
    ])
  );
  const episodeRows: PredictionQualityEpisodeRow[] = GAP_ASSUMPTION_HOURS.map((gapHours) => {
    const row = episodeByHours.get(gapHours);
    const snapshotsInWindow = intOf(row?.snapshots_in_window);
    const episodesTouchingWindow = intOf(row?.episodes_touching_window);
    const episodesStartedInWindow = intOf(row?.episodes_started_in_window);
    const episodesStartedBeforeWindow = intOf(row?.episodes_started_before_window);
    return {
      gapHours,
      snapshotsInWindow,
      episodesTouchingWindow,
      episodesStartedInWindow,
      episodesStartedBeforeWindow,
      avgSnapshotsPerEpisode:
        episodesTouchingWindow > 0
          ? round(snapshotsInWindow / episodesTouchingWindow, 2)
          : null,
    };
  });

  // Kiểm tra bucket gap: mọi gap phải rơi đúng một bucket. Nếu dữ liệu lệch,
  // báo lỗi thay vì trả phân phối thiếu.
  const bucketTotal = gaps.buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  if (bucketTotal !== gaps.n && Number.isFinite(gaps.n)) {
    throw new Error("Phân phối gap không khớp tổng số gap.");
  }
  if (gaps.n > 0 && gapBucketForSeconds(gaps.minSeconds ?? 0) === null) {
    throw new Error("Bucket gap không phủ giá trị gap nhỏ nhất.");
  }

  const horizonHours: Record<string, number> = {};
  for (const horizon of HORIZONS) horizonHours[horizon.id] = horizon.hours;

  return {
    version: PREDICTION_QUALITY_VERSION,
    generatedAt: new Date(now).toISOString(),
    basis: flags.basis,
    capped: flags.capped,
    truncated: flags.truncated,
    warning: flags.warning ?? (flags.capped ? CAPPED_WARNING : null),
    window: {
      days,
      since: since.toISOString(),
      until: until.toISOString(),
      rowsTotal,
      rowsScanned,
      capped: flags.capped,
      basis: flags.basis,
    },
    definitions: {
      horizonHours,
      outcomeStatuses: OUTCOME_STATUS_RULES,
      errorStatus: {
        status: "ERROR",
        derivable: false,
        count: null,
        note: ERROR_STATUS_NOTE,
      },
      coverageRule:
        "Mẫu số = số prediction đã trưởng thành theo horizon (có outcome hoặc đã qua horizon). Row có outcome được phân loại trước tuổi horizon. Tỷ lệ là 0..1.",
      neutralRule:
        "Neutral được tính vào coverage nếu có outcome; không tính hit-rate trong báo cáo này.",
      gapBuckets: GAP_BUCKETS,
      gapAssumptionHours: GAP_ASSUMPTION_HOURS,
      episodeRule:
        "Episode = chuỗi snapshot cùng (symbol, side) cùng bias, nối tiếp khi gap <= G giả định. Chỉ phân tích độ nhạy; chưa chốt G; không tính accuracy; không coi episode là quan sát độc lập.",
      boundaryRule:
        "Mỗi stream có thêm row gần nhất trước tập phân tích để xác định ranh giới. episodesStartedBeforeWindow chỉ nghĩa là episode được quan sát tiếp nối từ row biên; không biết thời điểm bắt đầu thật.",
    },
    snapshots: {
      totalRows: rowsScanned,
      bySide,
      byDaySide,
      byDaySymbolSide: {
        rows: detailRows,
        limit: maxDailySymbolRows,
        truncated: detailTruncated,
      },
    },
    coverage: {
      horizons: coverageHorizons,
      error: {
        derivable: false,
        count: null,
        note: ERROR_STATUS_NOTE,
      },
    },
    latency: { horizons: latencyHorizons },
    gaps,
    episodeSensitivity: {
      note: "G là giả định để đánh giá độ nhạy, không phải ngưỡng chính thức. episodesStartedBeforeWindow là phần tiếp nối được quan sát từ row biên, không phải thời điểm bắt đầu thật. Không tính accuracy theo episode.",
      rows: episodeRows,
    },
    limitations: [
      "Không xác minh được cửa sổ nến của outcome; RECORDED_UNVERIFIED không có nghĩa cửa sổ nến đầy đủ.",
      ERROR_STATUS_NOTE,
      "Snapshot và episode không phải quan sát độc lập thống kê.",
      "Báo cáo không tính prediction accuracy, không dùng Wilson CI và không đo lợi nhuận giao dịch.",
      `Giới hạn đầu vào: tối đa ${maxLogRows.toLocaleString("vi-VN")} row theo thứ tự ổn định (logged_at, id). COUNT và truy vấn SQL vẫn quét dữ liệu theo cửa sổ; giới hạn row không đồng nghĩa giới hạn chi phí truy vấn PostgreSQL.`,
      ...(flags.capped ? [CAPPED_WARNING] : []),
    ],
  };
}
