/**
 * P6-07D — Pipeline Orchestration
 *
 * PD-07A-01: Wire P6-04 → P6-05 → P6-06 after P6-03 snapshot.
 * PD-E2: Never block refresh on P6-04/05/06 failure.
 *
 * Orchestrates the frozen P6 downstream engines:
 *   P6-03 (already persisted by refresh) → P6-04 → P6-05 → P6-06.
 *   Each entity is independently wrapped in try/catch per PD-E2.
 */

import { readCurrentCoinSnapshots, readCurrentNarrativeSnapshots, readSnapshotHistoryUpTo, type SnapshotRecord } from "../snapshot/persistence";
import { detectRegime, REGIME_V1_VERSION } from "../regime";
import { persistRegimeState, readRegimeForSnapshot } from "../regime/persistence";
import type { RegimeSnapshotInput } from "../regime/types";
import { detectWarnings, WARNING_V1_VERSION } from "../warning";
import { persistWarning, updateWarningLifecycle, readActiveWarnings } from "../warning/persistence";
import type { WarningSnapshotInput, WarningRegimeInput } from "../warning/types";
import { aggregateIntelligence, SUMMARY_V1_VERSION, DEFAULT_SUMMARY_CONFIG } from "../aggregation";
import { persistSummary } from "../aggregation/persistence";

export type PipelineStatus = "OK" | "PARTIAL" | "FAILED";

export type PipelineFailureStage =
  | "PIPELINE"
  | "ENTITY"
  | "REGIME_PERSIST"
  | "WARNING_PERSIST"
  | "WARNING_LIFECYCLE"
  | "WARNING_READ"
  | "SUMMARY_PERSIST"
  | "SNAPSHOT_PERSIST";

export interface PipelineFailure {
  entityType: "coin" | "narrative" | "pipeline";
  entityId: number | null;
  stage: PipelineFailureStage;
  message: string;
}

export interface PipelineResult {
  /** OK = all entities/stages completed; PARTIAL = pipeline kept going (PD-E2) but some failed; FAILED = nothing processed. */
  status: PipelineStatus;
  regimeCount: number;
  warningCount: number;
  summaryCount: number;
  entityCount: number;
  succeededEntityCount: number;
  failedEntityCount: number;
  /** Total failures recorded (failures[] holds only the first MAX_PIPELINE_FAILURES). */
  failureCount: number;
  failures: PipelineFailure[];
}

const MAX_PIPELINE_FAILURES = 20;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─── MAPPING HELPERS ───────────────────────────────────────────────

/** Map SnapshotRecord to RegimeSnapshotInput (P6-04). */
function toRegimeSnapshotInput(
  snapshot: SnapshotRecord,
  entityType: "coin" | "narrative",
  entityId: number
): RegimeSnapshotInput {
  return {
    snapshot_id: snapshot.id,
    entity_type: entityType,
    entity_id: entityId,
    health_score: snapshot.healthScore ?? 50,
    calculation_time: snapshot.calculationTime ?? snapshot.windowEnd,
    quality_status: "UNKNOWN",
    freshness_status: "UNKNOWN",
  };
}

/** Map SnapshotRecord to WarningSnapshotInput (P6-05). */
function toWarningSnapshotInput(
  snapshot: SnapshotRecord,
  entityType: "coin" | "narrative",
  entityId: number
): WarningSnapshotInput {
  return {
    snapshot_id: snapshot.id,
    entity_type: entityType,
    entity_id: entityId,
    health_score: snapshot.healthScore ?? 50,
    confidence_score: snapshot.confidenceScore ?? null,
    calculation_time: snapshot.calculationTime ?? snapshot.windowEnd,
    window_end: snapshot.windowEnd,
    quality_status: "UNKNOWN",
    freshness_status: "UNKNOWN",
    quality_metadata: snapshot.qualityMetadata as Record<string, unknown> | null,
    freshness_metadata: snapshot.freshnessMetadata as Record<string, unknown> | null,
  };
}

/** Map RegimeOutput fields to WarningRegimeInput (P6-05). */
function toWarningRegimeInput(
  entityType: "coin" | "narrative",
  entityId: number,
  regime: { regimeState: string; confidence: number; consecutiveCount: number; healthScore: number; calculationTime: Date }
): WarningRegimeInput {
  return {
    entity_type: entityType,
    entity_id: entityId,
    regime_state: regime.regimeState,
    previous_state: null,
    confidence: regime.confidence,
    consecutive_count: regime.consecutiveCount,
    health_score: regime.healthScore,
    calculation_time: regime.calculationTime,
  };
}

// ─── SINGLE-ENTITY PIPELINE ───────────────────────────────────────

interface EntityProcessResult {
  regime: boolean;
  warnings: number;
  summary: boolean;
  failures: PipelineFailure[];
}

/** Process a single entity through P6-04 → P6-05 → P6-06. */
async function processEntity(
  entityType: "coin" | "narrative",
  entityId: number,
  currentSnapshot: SnapshotRecord
): Promise<EntityProcessResult> {
  let regimePersisted = false;
  let warningCount = 0;
  let summaryPersisted = false;
  const failures: PipelineFailure[] = [];
  const fail = (stage: PipelineFailureStage, message: string) => {
    failures.push({ entityType, entityId, stage, message });
  };

  // ── Step 1: P6-04 Regime Detection ──
  // Read the latest windows up to and including the current window (exclude future windows).
  // readSnapshotHistoryUpTo returns ASC (oldest → newest).
  const history = await readSnapshotHistoryUpTo(
    entityType,
    entityId,
    currentSnapshot.snapshotType as "COIN_HEALTH" | "NARRATIVE_HEALTH",
    currentSnapshot.windowEnd,
    100
  );
  const historicalSnapshots = history
    .filter((s) => s.id !== currentSnapshot.id)
    .map((s) => toRegimeSnapshotInput(s, entityType, entityId));

  // NH-04D.1: locate the current snapshot by ID, then take the snapshot
  // immediately before it as previous (do not index by array length).
  const currentIndex = history.findIndex((s) => s.id === currentSnapshot.id);
  if (currentIndex === -1) {
    // Current snapshot came from readCurrent*Snapshots but is missing from the
    // history query: the two read paths disagree. Fail the entity before any
    // write instead of silently treating it as a new entity.
    fail("PIPELINE", `current snapshot ${currentSnapshot.id} not found in snapshot history`);
    return { regime: false, warnings: 0, summary: false, failures };
  }
  const previousSnapshot = currentIndex > 0 ? history[currentIndex - 1] : null;

  // Read previous regime BEFORE persisting the new regime (NH-04D.1).
  // Link by snapshot_version_id (the snapshot the regime was calculated for).
  // This works for legacy rows (calculation_time = run time) and new rows
  // (calculation_time = window_end). Never fall back to CURRENT.
  const previousRegime = previousSnapshot
    ? await readRegimeForSnapshot(entityType, entityId, previousSnapshot.id)
    : null;

  if (previousSnapshot && previousRegime === null) {
    // Explicit transition: no trustworthy regime exists for the previous
    // window (legacy data not linked to its snapshot). Regime detection still
    // recomputes from full snapshot history; warning/summary comparisons treat
    // the previous regime as unavailable instead of reusing CURRENT.
    console.warn(
      `[P6-DOWNSTREAM] no previous regime linked to snapshot ${previousSnapshot.id} (${entityType}:${entityId}); previous regime treated as unavailable`
    );
  }

  const regimeInput = {
    entity_type: entityType as "coin" | "narrative",
    entity_id: entityId,
    current_snapshot: toRegimeSnapshotInput(currentSnapshot, entityType, entityId),
    historical_snapshots: historicalSnapshots,
    regime_version: REGIME_V1_VERSION,
    // Deterministic per window: lets regime persistence be idempotent without schema change
    calculation_time: currentSnapshot.windowEnd,
  };

  const regimeOutput = detectRegime(regimeInput);

  // Persist P6-04 regime
  const regimePersistResult = await persistRegimeState({
    entityType,
    entityId,
    regimeState: regimeOutput.regime_state,
    previousState: regimeOutput.previous_state,
    confidence: regimeOutput.confidence,
    consecutiveCount: regimeOutput.consecutive_count,
    healthScore: regimeOutput.health_score,
    regimeVersion: regimeOutput.regime_version,
    snapshotVersionId: regimeOutput.snapshot_version_id,
    provenance: regimeOutput.provenance,
    qualityMetadata: regimeOutput.quality_metadata,
    freshnessMetadata: regimeOutput.freshness_metadata,
    calculationTime: regimeOutput.calculation_time,
  });
  regimePersisted = regimePersistResult !== null;
  if (regimePersistResult === null) {
    // persistRegimeState catches its own error and returns null: propagate it.
    fail("REGIME_PERSIST", "persistRegimeState returned null");
  }

  // ── Step 2: P6-05 Warning Detection ──
  const currentSnapshotInput = toWarningSnapshotInput(currentSnapshot, entityType, entityId);
  const previousSnapshotInput = previousSnapshot ? toWarningSnapshotInput(previousSnapshot, entityType, entityId) : null;

  const currentRegimeForWarning = toWarningRegimeInput(entityType, entityId, {
    regimeState: regimeOutput.regime_state,
    confidence: regimeOutput.confidence,
    consecutiveCount: regimeOutput.consecutive_count,
    healthScore: regimeOutput.health_score,
    calculationTime: regimeOutput.calculation_time,
  });

  const previousRegimeForWarning = previousRegime
    ? toWarningRegimeInput(entityType, entityId, previousRegime)
    : null;

  // Get existing active warnings for dedup check.
  // readActiveWarnings catches its own error and returns []: propagate it.
  const onWarningReadFailure = (error: unknown) =>
    fail("WARNING_READ", `readActiveWarnings failed: ${errorMessage(error)}`);
  const existingActiveWarnings = await readActiveWarnings(
    entityType,
    entityId,
    onWarningReadFailure
  );

  const warningOutput = detectWarnings({
    entity_type: entityType,
    entity_id: entityId,
    current_snapshot: currentSnapshotInput,
    previous_snapshot: previousSnapshotInput,
    current_regime: currentRegimeForWarning,
    previous_regime: previousRegimeForWarning,
    warning_version: WARNING_V1_VERSION,
    calculation_time: new Date(),
    existing_active_warnings: existingActiveWarnings,
  });

  // Persist new warnings
  for (const candidate of warningOutput.warnings) {
    const persistResult = await persistWarning({
      entityType,
      entityId,
      warningType: candidate.warning_type,
      severity: candidate.severity,
      lifecycle: "ACTIVE",
      message: candidate.message,
      healthScore: candidate.health_score,
      previousHealthScore: candidate.previous_health_score,
      healthDelta: candidate.health_delta,
      regimeState: candidate.regime_state,
      previousRegimeState: candidate.previous_regime_state,
      confidence: candidate.confidence,
      dedupKey: candidate.dedup_key,
      qualityMetadata: candidate.quality_metadata,
      freshnessMetadata: candidate.freshness_metadata,
      evidence: candidate.evidence,
      version: WARNING_V1_VERSION,
      provenance: candidate.provenance,
      detectionWindow: candidate.detection_window,
      detectedAt: candidate.detected_at,
      effectiveFrom: candidate.detected_at,
    });
    if (persistResult.status === "PERSISTED") {
      warningCount++;
    } else if (persistResult.status === "FAILED") {
      // DUPLICATE is an expected dedup no-op; FAILED is an infrastructure error.
      fail(
        "WARNING_PERSIST",
        `persistWarning failed for ${candidate.warning_type}: ${persistResult.error}`
      );
    }
  }

  // Update lifecycle for warnings to resolve/supersede
  for (const warning of warningOutput.warnings_to_resolve) {
    if (await updateWarningLifecycle(warning.id, "RESOLVED")) {
      warningCount++;
    } else {
      fail("WARNING_LIFECYCLE", `updateWarningLifecycle(${warning.id}, RESOLVED) returned false`);
    }
  }
  for (const warning of warningOutput.warnings_to_supersede) {
    if (await updateWarningLifecycle(warning.id, "SUPERSEDED")) {
      warningCount++;
    } else {
      fail("WARNING_LIFECYCLE", `updateWarningLifecycle(${warning.id}, SUPERSEDED) returned false`);
    }
  }

  // ── Step 3: P6-06 Intelligence Aggregation ──
  const activeWarnings = await readActiveWarnings(entityType, entityId, onWarningReadFailure);
  const summaryInput = {
    entity_type: entityType,
    entity_id: entityId,
    timeframe: "DAILY" as const,
    current_snapshot: {
      snapshot_id: currentSnapshot.id,
      health_score: currentSnapshot.healthScore ?? null,
      confidence_score: currentSnapshot.confidenceScore ?? null,
      calculation_time: currentSnapshot.calculationTime ?? currentSnapshot.windowEnd,
      window_end: currentSnapshot.windowEnd,
      quality_status: "UNKNOWN",
      freshness_status: "UNKNOWN",
      quality_metadata: currentSnapshot.qualityMetadata as Record<string, unknown> | null,
      freshness_metadata: currentSnapshot.freshnessMetadata as Record<string, unknown> | null,
    },
    current_regime: {
      regime_id: regimePersistResult?.id ?? 0,
      regime_state: regimeOutput.regime_state,
      confidence: regimeOutput.confidence,
      calculation_time: regimeOutput.calculation_time,
    },
    previous: {
      previous_snapshot: previousSnapshot ? {
        snapshot_id: previousSnapshot.id,
        health_score: previousSnapshot.healthScore ?? null,
        confidence_score: previousSnapshot.confidenceScore ?? null,
        window_end: previousSnapshot.windowEnd,
      } : null,
      previous_regime_state: previousRegime?.regimeState ?? null,
      previous_calculated_at: previousRegime?.calculationTime ?? null,
    },
    active_warnings: activeWarnings.map((w) => ({
      warning_id: w.id,
      warning_type: w.warning_type,
      severity: w.severity,
      message: w.message,
      detection_window: w.detection_window,
      detected_at: w.detected_at,
      effective_until: w.effective_until ?? null,
    })),
    recently_resolved_warnings: warningOutput.warnings_to_resolve.map((w) => ({
      warning_id: w.id,
      warning_type: w.warning_type,
      severity: w.severity,
      message: w.message,
      detection_window: w.detection_window,
      detected_at: w.detected_at,
      effective_until: w.effective_until ?? null,
    })),
    calculation_time: new Date(),
    version: SUMMARY_V1_VERSION,
    config: DEFAULT_SUMMARY_CONFIG,
  };

  const summary = aggregateIntelligence(summaryInput);

  if (summary) {
    const summaryPersistResult = await persistSummary(summary);
    summaryPersisted = summaryPersistResult !== null;
    if (summaryPersistResult === null) {
      // persistSummary catches its own error and returns null: propagate it.
      fail("SUMMARY_PERSIST", "persistSummary returned null");
    }
  }

  return { regime: regimePersisted, warnings: warningCount, summary: summaryPersisted, failures };
}

// ─── MAIN PIPELINE ─────────────────────────────────────────────────

/**
 * Keep only the latest snapshot per entity (by window_end, then id).
 * NH-04D.1: pipeline processes current snapshots, not the full historical set.
 */
function selectLatestSnapshotPerEntity<
  T extends SnapshotRecord & { entityType: "coin" | "narrative" }
>(snapshots: T[]): T[] {
  const latest = new Map<string, T>();
  for (const snapshot of snapshots) {
    const key = `${snapshot.entityType}:${snapshot.entityId}:${snapshot.snapshotType}`;
    const existing = latest.get(key);
    if (
      !existing ||
      snapshot.windowEnd.getTime() > existing.windowEnd.getTime() ||
      (snapshot.windowEnd.getTime() === existing.windowEnd.getTime() && snapshot.id > existing.id)
    ) {
      latest.set(key, snapshot);
    }
  }
  return Array.from(latest.values()).sort(
    (a, b) => a.entityType.localeCompare(b.entityType) || a.entityId - b.entityId
  );
}

export interface P6DownstreamPipelineOptions {
  /**
   * Snapshot IDs persisted by P6-03 in this refresh run.
   * When given, only these snapshots are processed (exact run identity, no clock).
   */
  readonly snapshotIds?: ReadonlyArray<number>;
}

/**
 * Run the P6 downstream pipeline: P6-04 → P6-05 → P6-06.
 * Called after P6-03 snapshot generation completes.
 *
 * Processes each entity independently per PD-E2.
 * NH-04D.1: only the latest snapshot per entity is processed; when
 * `snapshotIds` is given, only snapshots persisted by this refresh run are used.
 */
export async function runP6DownstreamPipeline(
  options: P6DownstreamPipelineOptions = {}
): Promise<PipelineResult> {
  const result: PipelineResult = {
    status: "OK",
    regimeCount: 0,
    warningCount: 0,
    summaryCount: 0,
    entityCount: 0,
    succeededEntityCount: 0,
    failedEntityCount: 0,
    failureCount: 0,
    failures: [],
  };

  const recordFailure = (failure: PipelineFailure) => {
    result.failureCount++;
    if (result.failures.length < MAX_PIPELINE_FAILURES) {
      result.failures.push(failure);
    }
  };

  try {
    // Read all current snapshots (coins + narratives)
    const coinSnapshots = await readCurrentCoinSnapshots();

    // Also read current narrative snapshots
    const currentNarrativeSnapshots = await readCurrentNarrativeSnapshots();

    const readSnapshotRows = coinSnapshots.length + currentNarrativeSnapshots.length;
    const snapshotIdSet = options.snapshotIds ? new Set(options.snapshotIds) : null;

    const refreshedSnapshots = [
      ...coinSnapshots.map((s) => ({ ...s, entityType: "coin" as const })),
      ...currentNarrativeSnapshots.map((s) => ({ ...s, entityType: "narrative" as const })),
    ].filter((s) => snapshotIdSet === null || snapshotIdSet.has(s.id));

    // NH-04D.1: every snapshot ID persisted by this run must be accounted for.
    // A missing ID means an entity would be silently skipped -> record failure.
    if (options.snapshotIds) {
      const foundIds = new Set(refreshedSnapshots.map((s) => s.id));
      const missingIds = options.snapshotIds.filter((id) => !foundIds.has(id));
      if (missingIds.length > 0) {
        const sample = missingIds.slice(0, 10).join(",");
        const more = missingIds.length > 10 ? ` (+${missingIds.length - 10} more)` : "";
        recordFailure({
          entityType: "pipeline",
          entityId: null,
          stage: "PIPELINE",
          message: `persisted snapshot IDs not found as CURRENT: ${sample}${more}`,
        });
      }
    }

    const allCurrentSnapshots = selectLatestSnapshotPerEntity(refreshedSnapshots);

    if (allCurrentSnapshots.length === 0) {
      result.status = result.failureCount === 0 ? "OK" : "FAILED";
      console.log(
        result.failureCount === 0
          ? "P6 downstream pipeline: no snapshots to process"
          : `P6 downstream pipeline: no snapshots to process (failures=${result.failureCount})`
      );
      return result;
    }

    const coinCount = allCurrentSnapshots.filter((s) => s.entityType === "coin").length;
    const narrativeCount = allCurrentSnapshots.length - coinCount;
    result.entityCount = allCurrentSnapshots.length;
    console.log(`P6 downstream pipeline: processing ${allCurrentSnapshots.length} entities (${coinCount} coins, ${narrativeCount} narratives) from ${readSnapshotRows} snapshot rows`);

    // Process each entity independently (PD-E2: entity failure does not block others)
    for (const snapshot of allCurrentSnapshots) {
      const entityType = snapshot.entityType;
      const entityId = snapshot.entityId;

      try {
        const entityResult = await processEntity(entityType, entityId, snapshot);
        if (entityResult.regime) result.regimeCount++;
        result.warningCount += entityResult.warnings;
        if (entityResult.summary) result.summaryCount++;
        for (const failure of entityResult.failures) recordFailure(failure);
        if (entityResult.failures.length === 0) {
          result.succeededEntityCount++;
        } else {
          result.failedEntityCount++;
        }
      } catch (error) {
        // PD-E2: entity-level failure does not block other entities
        console.error(`P6 downstream pipeline: entity ${entityType}:${entityId} failed (non-blocking):`, error);
        recordFailure({
          entityType,
          entityId,
          stage: "ENTITY",
          message: errorMessage(error),
        });
        result.failedEntityCount++;
      }
    }

    // OK = every entity completed every stage
    // PARTIAL = at least one entity/stage failed, but at least one entity completed
    // FAILED = every processed entity failed (or pipeline could not process)
    result.status =
      result.failureCount === 0
        ? "OK"
        : result.succeededEntityCount === 0
          ? "FAILED"
          : "PARTIAL";
    console.log(
      `P6 downstream pipeline: status=${result.status} regime=${result.regimeCount} warnings=${result.warningCount} summaries=${result.summaryCount} entities=${result.succeededEntityCount}/${result.entityCount} failures=${result.failureCount}`
    );
  } catch (error) {
    console.error("P6 downstream pipeline error (non-blocking):", error);
    recordFailure({
      entityType: "pipeline",
      entityId: null,
      stage: "PIPELINE",
      message: errorMessage(error),
    });
    result.status = "FAILED";
  }

  return result;
}
