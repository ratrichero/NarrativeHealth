// NH-03B — đọc `radar_bias_log` + `radar_bias_outcome` (chỉ SELECT) để báo cáo
// accuracy/consistency mô tả. Mọi token bias-log dùng chung một selected set:
// tối đa 500.000 row mới nhất theo (logged_at DESC, id DESC) + boundary row
// riêng từng (symbol, side). Không ghi DB, không sửa outcome, không dùng
// Wilson CI, không tính episode accuracy, không query track record.

import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { HORIZONS, type HorizonId } from "./ledger";
import {
  CAPPED_WARNING,
  GAP_ASSUMPTION_HOURS,
  GAP_BUCKETS,
  MAX_LOG_ROWS,
  buildBasisFlags,
} from "./prediction-quality";
import {
  ACCURACY_CONSISTENCY_VERSION,
  CANDLE_ALIGNMENT_NOTE,
  DIRECTIONAL_RULE,
  ENTRY_AWARE_POPULATION_NOTE,
  ENTRY_AWARE_REFERENCE_NOTE,
  ENTRY_AWARE_REFERENCE_PATH,
  LATE_THRESHOLDS_HOURS,
  POPULATION_RULE,
  TOP_DOMINANT_STREAMS_LIMIT,
  TOP_LATE_SYMBOLS_LIMIT,
  clampAccuracyConsistencyDays,
  directionalWinRatePct,
  episodeToSnapshotRatio,
  normalizeGroupKey,
  round,
  type AccuracyConsistencyPayload,
  type DirectionalGroupRow,
  type DirectionalSummaryRow,
  type EpisodeSensitivityRow,
  type IncompleteLatencyRow,
  type OverduePendingRow,
  type RecordedLatencyRow,
  type RecordingActivityRow,
  type TopLateSymbolRow,
} from "./accuracy-consistency";

export interface AccuracyConsistencyReadOptions {
  days?: unknown;
  now?: number;
  /** Chỉ dùng cho test: hạ trần row để kiểm tra capped/boundary/selected set. */
  maxLogRows?: number;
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

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

interface CutoffKey {
  id: string;
  loggedAt: Date;
}

interface MetaRow {
  rows_scanned: number | string;
  boundary_rows: number | string;
}

interface DirectionalDbRow {
  horizon: string;
  group_key: string;
  n_with_close: number | string;
  n_directional: number | string;
  wins: number | string;
  avg_return_pct: number | string | null;
  avg_relative_pct: number | string | null;
  avg_mfe_pct: number | string | null;
  avg_mae_pct: number | string | null;
}

interface LatencyDbRow {
  horizon: string;
  hours: number | string;
  n: number | string;
  min_seconds: number | string | null;
  median_seconds: number | string | null;
  p95_seconds: number | string | null;
  max_seconds: number | string | null;
  negative_count: number | string;
  excess_min_seconds: number | string | null;
  excess_median_seconds: number | string | null;
  excess_p95_seconds: number | string | null;
  excess_max_seconds: number | string | null;
  late_1h: number | string;
  late_6h: number | string;
  late_24h: number | string;
  [key: string]: unknown;
}

interface IncompleteDbRow {
  horizon: string;
  n: number | string;
  median_seconds: number | string | null;
  p95_seconds: number | string | null;
  max_seconds: number | string | null;
}

interface OverdueDbRow {
  horizon: string;
  hours: number | string;
  n: number | string;
  median_overdue_seconds: number | string | null;
  p95_overdue_seconds: number | string | null;
  max_overdue_seconds: number | string | null;
}

interface TopLateDbRow {
  symbol: string;
  horizon: string;
  n: number | string;
  median_latency_seconds: number | string | null;
  median_excess_seconds: number | string | null;
}

interface ActivityDbRow {
  day: string;
  outcomes_recorded: number | string;
  first_computed: unknown;
  last_computed: unknown;
}

interface DominantDbRow {
  symbol: string;
  side: string;
  n: number | string;
  share_pct: number | string | null;
}

interface GapDbRow {
  n: number | string;
  min_seconds: number | string | null;
  median_seconds: number | string | null;
  p95_seconds: number | string | null;
  max_seconds: number | string | null;
  [key: string]: unknown;
}

interface EpisodeDbRow {
  gap_hours: number | string;
  snapshots_in_window: number | string;
  episodes_touching_window: number | string;
  episodes_started_in_window: number | string;
  episodes_started_before_window: number | string;
}

const HORIZON_ORDER = new Map<string, number>(HORIZONS.map((h, index) => [h.id, index]));

function byHorizonThenKey(a: DirectionalGroupRow, b: DirectionalGroupRow): number {
  const ha = HORIZON_ORDER.get(a.horizon) ?? 99;
  const hb = HORIZON_ORDER.get(b.horizon) ?? 99;
  return ha - hb || a.key.localeCompare(b.key);
}

function mapDirectionalRows(result: unknown): DirectionalGroupRow[] {
  return (rowsOf(result) as unknown as DirectionalDbRow[])
    .map((row) => {
      const nWithClose = intOf(row.n_with_close);
      const nDirectional = intOf(row.n_directional);
      const wins = intOf(row.wins);
      return {
        horizon: String(row.horizon) as HorizonId,
        key: normalizeGroupKey(row.group_key),
        nWithClose,
        nDirectional,
        wins,
        winRatePct: directionalWinRatePct(wins, nDirectional),
        avgReturnPct: round(numberOrNull(row.avg_return_pct)),
        avgRelativePct: round(numberOrNull(row.avg_relative_pct)),
        avgMfePct: round(numberOrNull(row.avg_mfe_pct)),
        avgMaePct: round(numberOrNull(row.avg_mae_pct)),
      };
    })
    .sort(byHorizonThenKey);
}

export async function readAccuracyConsistency(
  options: AccuracyConsistencyReadOptions = {}
): Promise<AccuracyConsistencyPayload> {
  const days = clampAccuracyConsistencyDays(options.days);
  const now = options.now ?? Date.now();
  const until = new Date(now);
  const since = new Date(now - days * 86_400_000);
  const maxLogRows = Math.max(1, Math.floor(options.maxLogRows ?? MAX_LOG_ROWS));

  const countResult = await db.execute(sql`
    SELECT count(*)::int AS total
    FROM radar_bias_log
    WHERE logged_at >= ${since}
      AND logged_at <= ${until}
  `);
  const rowsTotal = intOf(rowsOf(countResult)[0]?.total);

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
        loggedAt:
          row.logged_at instanceof Date ? row.logged_at : new Date(String(row.logged_at)),
      };
    }
  }

  // selected: tuple (logged_at, id) >= mốc khóa khi capped; toàn cửa sổ khi không capped.
  const selectedWhere: SQL = cutoff
    ? sql`l.logged_at >= ${since}
          AND l.logged_at <= ${until}
          AND (l.logged_at, l.id) >= (${cutoff.loggedAt}::timestamptz, ${cutoff.id}::bigint)`
    : sql`l.logged_at >= ${since}
          AND l.logged_at <= ${until}`;

  // boundary: row ngay trước first selected của từng stream khi capped; row gần
  // nhất trước since khi không capped. So sánh theo tuple (logged_at, id).
  const boundaryWhere: SQL = cutoff
    ? sql`(l.logged_at, l.id) < (${cutoff.loggedAt}::timestamptz, ${cutoff.id}::bigint)`
    : sql`l.logged_at < ${since}`;

  // CTE dùng chung cho MỌI metric bias-log.
  const commonCtes = sql`
    WITH base AS MATERIALIZED (
      SELECT l.id, l.logged_at, l.symbol, l.side, l.bias, l.regime, l.engine_version
      FROM radar_bias_log l
      WHERE ${selectedWhere}
    ),
    streams AS (
      SELECT DISTINCT symbol, side FROM base
    ),
    boundary_rows AS (
      SELECT DISTINCT ON (l.symbol, l.side)
             l.id, l.logged_at, l.symbol, l.side, l.bias, l.regime, l.engine_version
      FROM radar_bias_log l
      JOIN streams s ON s.symbol = l.symbol AND s.side = l.side
      WHERE ${boundaryWhere}
      ORDER BY l.symbol, l.side, l.logged_at DESC, l.id DESC
    ),
    selected_log_rows AS (
      SELECT id, logged_at, symbol, side, bias, regime, engine_version, true AS in_window
      FROM base
      UNION ALL
      SELECT id, logged_at, symbol, side, bias, regime, engine_version, false AS in_window
      FROM boundary_rows
    )
  `;

  const horizonValues = sql.join(
    HORIZONS.map((horizon) => sql`(${horizon.id}::text, ${horizon.hours}::int)`),
    sql`, `
  );
  const horizonsCte = sql`, horizons(horizon, hours) AS (VALUES ${horizonValues})`;

  const gValues = sql.join(
    GAP_ASSUMPTION_HOURS.map((hours) => sql`(${hours}::float8)`),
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

  function directionalQuery(dimension: SQL): SQL {
    return sql`
      ${commonCtes}
      SELECT o.horizon,
             ${dimension} AS group_key,
             count(*)::int AS n_with_close,
             count(*) FILTER (WHERE o.win IS NOT NULL)::int AS n_directional,
             count(*) FILTER (WHERE o.win = true)::int AS wins,
             avg(o.close_pct)::float8 AS avg_return_pct,
             avg(o.relative_pct)::float8 AS avg_relative_pct,
             avg(o.mfe_pct)::float8 AS avg_mfe_pct,
             avg(o.mae_pct)::float8 AS avg_mae_pct
      FROM selected_log_rows l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      WHERE l.in_window = true
        AND o.close_pct IS NOT NULL
      GROUP BY o.horizon, ${dimension}
      ORDER BY o.horizon, group_key
    `;
  }

  const [
    metaResult,
    biasResult,
    sideResult,
    regimeResult,
    engineResult,
    recordedLatencyResult,
    incompleteLatencyResult,
    overduePendingResult,
    topLateResult,
    activityResult,
    dominantResult,
    gapResult,
    episodeResult,
  ] = await Promise.all([
    db.execute(sql`
      ${commonCtes}
      SELECT (SELECT count(*)::int FROM base) AS rows_scanned,
             (SELECT count(*)::int FROM boundary_rows) AS boundary_rows
    `),
    db.execute(directionalQuery(sql`COALESCE(l.bias, 'unknown')`)),
    db.execute(directionalQuery(sql`COALESCE(l.side, 'unknown')`)),
    db.execute(directionalQuery(sql`COALESCE(l.regime, 'unknown')`)),
    db.execute(directionalQuery(sql`COALESCE(l.engine_version, 'unknown')`)),
    db.execute(sql`
      ${commonCtes}${horizonsCte}
      SELECT o.horizon,
             h.hours,
             count(*)::int AS n,
             min(extract(epoch FROM (o.computed_at - l.logged_at)))::float8 AS min_seconds,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))
             )::float8 AS median_seconds,
             percentile_cont(0.95) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))
             )::float8 AS p95_seconds,
             max(extract(epoch FROM (o.computed_at - l.logged_at)))::float8 AS max_seconds,
             count(*) FILTER (WHERE o.computed_at < l.logged_at)::int AS negative_count,
             min(extract(epoch FROM (o.computed_at - l.logged_at)) - h.hours * 3600)::float8
               AS excess_min_seconds,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at)) - h.hours * 3600
             )::float8 AS excess_median_seconds,
             percentile_cont(0.95) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at)) - h.hours * 3600
             )::float8 AS excess_p95_seconds,
             max(extract(epoch FROM (o.computed_at - l.logged_at)) - h.hours * 3600)::float8
               AS excess_max_seconds,
             count(*) FILTER (
               WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours * 3600 + 3600
             )::int AS late_1h,
             count(*) FILTER (
               WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours * 3600 + 21600
             )::int AS late_6h,
             count(*) FILTER (
               WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours * 3600 + 86400
             )::int AS late_24h
      FROM selected_log_rows l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      JOIN horizons h ON h.horizon = o.horizon
      WHERE l.in_window = true
        AND o.close_pct IS NOT NULL
      GROUP BY o.horizon, h.hours
      ORDER BY h.hours
    `),
    db.execute(sql`
      ${commonCtes}
      SELECT o.horizon,
             count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))
             )::float8 AS median_seconds,
             percentile_cont(0.95) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))
             )::float8 AS p95_seconds,
             max(extract(epoch FROM (o.computed_at - l.logged_at)))::float8 AS max_seconds
      FROM selected_log_rows l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      WHERE l.in_window = true
        AND o.close_pct IS NULL
      GROUP BY o.horizon
    `),
    db.execute(sql`
      ${commonCtes}${horizonsCte}
      SELECT h.horizon,
             h.hours,
             count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (
                 ${until}::timestamptz - (l.logged_at + make_interval(hours => h.hours))
               ))
             )::float8 AS median_overdue_seconds,
             percentile_cont(0.95) WITHIN GROUP (
               ORDER BY extract(epoch FROM (
                 ${until}::timestamptz - (l.logged_at + make_interval(hours => h.hours))
               ))
             )::float8 AS p95_overdue_seconds,
             max(extract(epoch FROM (
               ${until}::timestamptz - (l.logged_at + make_interval(hours => h.hours))
             )))::float8 AS max_overdue_seconds
      FROM selected_log_rows l
      CROSS JOIN horizons h
      WHERE l.in_window = true
        AND l.logged_at <= ${until}::timestamptz - make_interval(hours => h.hours)
        AND NOT EXISTS (
          SELECT 1 FROM radar_bias_outcome o
          WHERE o.log_id = l.id AND o.horizon = h.horizon
        )
      GROUP BY h.horizon, h.hours
      ORDER BY h.hours
    `),
    db.execute(sql`
      ${commonCtes}${horizonsCte}
      SELECT l.symbol,
             o.horizon,
             count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))
             )::float8 AS median_latency_seconds,
             percentile_cont(0.5) WITHIN GROUP (
               ORDER BY extract(epoch FROM (o.computed_at - l.logged_at)) - h.hours * 3600
             )::float8 AS median_excess_seconds
      FROM selected_log_rows l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      JOIN horizons h ON h.horizon = o.horizon
      WHERE l.in_window = true
        AND o.close_pct IS NOT NULL
      GROUP BY l.symbol, o.horizon, h.hours
      ORDER BY median_excess_seconds DESC NULLS LAST, n DESC, l.symbol ASC, o.horizon ASC
      LIMIT ${TOP_LATE_SYMBOLS_LIMIT}
    `),
    db.execute(sql`
      ${commonCtes}
      SELECT to_char(o.computed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
             count(*)::int AS outcomes_recorded,
             min(o.computed_at) AS first_computed,
             max(o.computed_at) AS last_computed
      FROM selected_log_rows l
      JOIN radar_bias_outcome o ON o.log_id = l.id
      WHERE l.in_window = true
        AND o.computed_at >= ${since}
      GROUP BY 1
      ORDER BY 1
    `),
    db.execute(sql`
      ${commonCtes}
      SELECT symbol,
             side,
             count(*)::int AS n,
             round(100.0 * count(*) / sum(count(*)) OVER (), 2)::float8 AS share_pct
      FROM selected_log_rows
      WHERE in_window = true
      GROUP BY symbol, side
      ORDER BY n DESC, symbol ASC, side ASC
      LIMIT ${TOP_DOMINANT_STREAMS_LIMIT}
    `),
    db.execute(sql`
      ${commonCtes},
      ordered AS (
        SELECT symbol, side, logged_at, id, in_window,
               lag(logged_at) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_at
        FROM selected_log_rows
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
             ${bucketSelects}
      FROM gaps
    `),
    db.execute(sql`
      ${commonCtes},
      gvals AS (
        SELECT gap_hours FROM (VALUES ${gValues}) AS v(gap_hours)
      ),
      ordered AS (
        SELECT symbol, side, logged_at, bias, id, in_window,
               lag(logged_at) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_at,
               lag(bias) OVER (
                 PARTITION BY symbol, side ORDER BY logged_at, id
               ) AS prev_bias
        FROM selected_log_rows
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

  const meta = (rowsOf(metaResult)[0] ?? {}) as unknown as MetaRow;
  const rowsScanned = intOf(meta.rows_scanned);
  const boundaryRows = intOf(meta.boundary_rows);
  const flags = buildBasisFlags({
    rowsTotal,
    rowsScanned,
    snapshotDetailTruncated: false,
  });

  const byHorizonBias = mapDirectionalRows(biasResult);
  const byHorizonSide = mapDirectionalRows(sideResult);
  const byHorizonRegime = mapDirectionalRows(regimeResult);
  const byHorizonEngine = mapDirectionalRows(engineResult);

  const directionalSummary: DirectionalSummaryRow[] = HORIZONS.map((horizon) => {
    const rows = byHorizonBias.filter((row) => row.horizon === horizon.id);
    return {
      horizon: horizon.id,
      nWithClose: rows.reduce((sum, row) => sum + row.nWithClose, 0),
      nDirectional: rows.reduce((sum, row) => sum + row.nDirectional, 0),
      wins: rows.reduce((sum, row) => sum + row.wins, 0),
    };
  });

  const latencyByHorizon = new Map(
    (rowsOf(recordedLatencyResult) as unknown as LatencyDbRow[]).map((row) => [
      String(row.horizon),
      row,
    ])
  );
  const recordedUnverified: RecordedLatencyRow[] = HORIZONS.map((horizon) => {
    const row = latencyByHorizon.get(horizon.id);
    return {
      horizon: horizon.id,
      n: intOf(row?.n),
      minSeconds: round(numberOrNull(row?.min_seconds)),
      medianSeconds: round(numberOrNull(row?.median_seconds)),
      p95Seconds: round(numberOrNull(row?.p95_seconds)),
      maxSeconds: round(numberOrNull(row?.max_seconds)),
      negativeCount: intOf(row?.negative_count),
      excessMinSeconds: round(numberOrNull(row?.excess_min_seconds)),
      excessMedianSeconds: round(numberOrNull(row?.excess_median_seconds)),
      excessP95Seconds: round(numberOrNull(row?.excess_p95_seconds)),
      excessMaxSeconds: round(numberOrNull(row?.excess_max_seconds)),
      lateCounts: LATE_THRESHOLDS_HOURS.map((thresholdHours) => ({
        thresholdHours,
        excessSeconds: thresholdHours * 3600,
        count: intOf(row?.[`late_${thresholdHours}h`]),
      })),
    };
  });

  const incompleteByHorizon = new Map(
    (rowsOf(incompleteLatencyResult) as unknown as IncompleteDbRow[]).map((row) => [
      String(row.horizon),
      row,
    ])
  );
  const incomplete: IncompleteLatencyRow[] = HORIZONS.map((horizon) => {
    const row = incompleteByHorizon.get(horizon.id);
    return {
      horizon: horizon.id,
      n: intOf(row?.n),
      medianSeconds: round(numberOrNull(row?.median_seconds)),
      p95Seconds: round(numberOrNull(row?.p95_seconds)),
      maxSeconds: round(numberOrNull(row?.max_seconds)),
    };
  });

  const overdueByHorizon = new Map(
    (rowsOf(overduePendingResult) as unknown as OverdueDbRow[]).map((row) => [
      String(row.horizon),
      row,
    ])
  );
  const overduePending: OverduePendingRow[] = HORIZONS.map((horizon) => {
    const row = overdueByHorizon.get(horizon.id);
    return {
      horizon: horizon.id,
      hours: horizon.hours,
      n: intOf(row?.n),
      medianOverdueSeconds: round(numberOrNull(row?.median_overdue_seconds)),
      p95OverdueSeconds: round(numberOrNull(row?.p95_overdue_seconds)),
      maxOverdueSeconds: round(numberOrNull(row?.max_overdue_seconds)),
    };
  });

  const topLateSymbols: TopLateSymbolRow[] = (
    rowsOf(topLateResult) as unknown as TopLateDbRow[]
  ).map((row) => ({
    symbol: String(row.symbol),
    horizon: String(row.horizon) as HorizonId,
    n: intOf(row.n),
    medianLatencySeconds: round(numberOrNull(row.median_latency_seconds)),
    medianExcessSeconds: round(numberOrNull(row.median_excess_seconds)),
  }));

  const recordingActivityByDay: RecordingActivityRow[] = (
    rowsOf(activityResult) as unknown as ActivityDbRow[]
  ).map((row) => ({
    day: String(row.day),
    outcomesRecorded: intOf(row.outcomes_recorded),
    firstComputed: isoOrNull(row.first_computed),
    lastComputed: isoOrNull(row.last_computed),
  }));

  const dominantStreams = (rowsOf(dominantResult) as unknown as DominantDbRow[]).map(
    (row) => ({
      symbol: String(row.symbol),
      side: String(row.side),
      n: intOf(row.n),
      sharePct: round(numberOrNull(row.share_pct)),
    })
  );

  const gapRow = (rowsOf(gapResult)[0] ?? {}) as unknown as GapDbRow;
  const gapDistribution = {
    n: intOf(gapRow.n),
    minSeconds: round(numberOrNull(gapRow.min_seconds)),
    medianSeconds: round(numberOrNull(gapRow.median_seconds)),
    p95Seconds: round(numberOrNull(gapRow.p95_seconds)),
    maxSeconds: round(numberOrNull(gapRow.max_seconds)),
    boundaryRowsUsed: boundaryRows,
    buckets: GAP_BUCKETS.map((bucket, index) => ({
      ...bucket,
      count: intOf(gapRow[`bucket_${index}`]),
    })),
  };

  const episodeByHours = new Map(
    (rowsOf(episodeResult) as unknown as EpisodeDbRow[]).map((row) => [
      Number(row.gap_hours),
      row,
    ])
  );
  const episodesByG: EpisodeSensitivityRow[] = GAP_ASSUMPTION_HOURS.map((gapHours) => {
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
      episodeToSnapshotRatio: episodeToSnapshotRatio(episodesTouchingWindow, snapshotsInWindow),
    };
  });

  return {
    version: ACCURACY_CONSISTENCY_VERSION,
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
      boundaryRows,
      basis: flags.basis,
    },
    definitions: {
      directionalRule: DIRECTIONAL_RULE,
      populationRule: POPULATION_RULE,
      lateThresholdsHours: LATE_THRESHOLDS_HOURS,
      candleAlignmentNote: CANDLE_ALIGNMENT_NOTE,
      latencyRule:
        "RECORDED_UNVERIFIED: latency = logged_at → computed_at (gồm horizon). INCOMPLETE: thời gian đến lần ghi nhận incomplete, không gọi là successful outcome latency. PENDING đã trưởng thành: overdue_pending_seconds = asOf - (logged_at + horizon). IMMATURE: chưa đo late outcome.",
      overdueRule:
        "overdue_pending_seconds đo backlog chưa xử lý tại asOf = until; chỉ tính row in_window đã qua horizon và chưa có outcome.",
      episodeRule:
        "Episode chỉ đo cấu trúc/mức lặp theo G giả định; snapshot-weighted, không phải quan sát độc lập thống kê, không tính accuracy theo episode, không dùng Wilson CI.",
      boundaryRule:
        "Boundary chọn riêng từng (symbol, side) theo tuple (logged_at, id): khi capped là row ngay trước row đầu tiên được chọn của stream; khi không capped là row gần nhất trước since. Boundary chỉ dùng cho continuity, không tính vào snapshot metrics.",
      referenceRule: ENTRY_AWARE_REFERENCE_NOTE,
    },
    directional: {
      byHorizonBias,
      byHorizonSide,
      byHorizonRegime,
      byHorizonEngine,
    },
    latency: {
      recordedUnverified,
      incomplete,
      overduePending,
      topLateSymbols,
      recordingActivityByDay,
    },
    pseudoReplication: {
      snapshots: rowsScanned,
      episodesByG,
      dominantStreams,
      gapDistribution,
    },
    directionalVsEntryAware: {
      directionalSummary,
      entryAwareReference: {
        path: ENTRY_AWARE_REFERENCE_PATH,
        note: ENTRY_AWARE_REFERENCE_NOTE,
      },
      populationNote: ENTRY_AWARE_POPULATION_NOTE,
    },
    limitations: [
      "Directional win rate là snapshot-weighted descriptive metric, không phải independent prediction accuracy và không phải lợi nhuận giao dịch.",
      "Không dùng Wilson CI; snapshot và episode không phải quan sát độc lập thống kê.",
      "RECORDED_UNVERIFIED chưa xác minh cửa sổ nến đầy đủ; ENTRY_AWARE chỉ tham chiếu track record hiện có.",
      CANDLE_ALIGNMENT_NOTE,
      "Outcome recording activity by day không chứng minh scheduler downtime; chưa có scheduler run log độc lập.",
      `Giới hạn đầu vào: tối đa ${maxLogRows.toLocaleString("vi-VN")} row theo thứ tự ổn định (logged_at, id); boundary row không tính vào snapshot.`,
      ...(flags.capped ? [CAPPED_WARNING] : []),
    ],
  };
}
