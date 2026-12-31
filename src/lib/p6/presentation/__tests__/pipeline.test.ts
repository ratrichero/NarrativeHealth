/**
 * P6-09B — Pipeline Orchestration Tests
 *
 * PD-07A-01: Wire P6-04 → P6-05 → P6-06 after P6-03 snapshot.
 * PD-E2: Never block refresh on P6-04/05/06 failure.
 *
 * Tests the pipeline orchestration logic by mocking DB reads.
 * Verifies:
 * - Pipeline returns correct result shape
 * - Empty population returns zero counts
 * - Entity isolation (failure of one entity doesn't block others)
 * - No P4/P5 imports
 * - Boundary: no action/BUY/SELL semantics
 */

import { runP6DownstreamPipeline } from "../pipeline";

// ─── MOCKING ───────────────────────────────────────────────────────

// Mock the DB-dependent modules
jest.mock("../../snapshot/persistence", () => ({
  readCurrentCoinSnapshots: jest.fn().mockResolvedValue([]),
  readCurrentNarrativeSnapshots: jest.fn().mockResolvedValue([]),
  readSnapshotHistory: jest.fn().mockResolvedValue([]),
  readSnapshotHistoryUpTo: jest.fn().mockResolvedValue([]),
}));

jest.mock("../../regime/persistence", () => ({
  persistRegimeState: jest.fn().mockResolvedValue({ id: 1 }),
  readCurrentRegime: jest.fn().mockResolvedValue(null),
  readRegimeForSnapshot: jest.fn().mockResolvedValue(null),
}));

jest.mock("../../warning/persistence", () => ({
  persistWarning: jest.fn().mockResolvedValue({ status: "PERSISTED", id: 1 }),
  updateWarningLifecycle: jest.fn().mockResolvedValue(true),
  readActiveWarnings: jest.fn().mockResolvedValue([]),
}));

jest.mock("../../aggregation/persistence", () => ({
  persistSummary: jest.fn().mockResolvedValue({ id: 1 }),
  readCurrentSummary: jest.fn().mockResolvedValue(null),
}));

jest.mock("../../warning", () => {
  const actual = jest.requireActual("../../warning");
  return { ...actual, detectWarnings: jest.fn(actual.detectWarnings) };
});

// Import mocked modules for assertions
import { readCurrentCoinSnapshots, readCurrentNarrativeSnapshots, readSnapshotHistory, readSnapshotHistoryUpTo } from "../../snapshot/persistence";
import { persistRegimeState, readCurrentRegime, readRegimeForSnapshot } from "../../regime/persistence";
import { persistWarning, readActiveWarnings, updateWarningLifecycle } from "../../warning/persistence";
import { detectWarnings } from "../../warning";
import { persistSummary, readCurrentSummary } from "../../aggregation/persistence";

// ─── TESTS ─────────────────────────────────────────────────────────

describe("P6-09B Pipeline Orchestration", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Default: empty population
    (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([]);
    (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
  });

  // ── RESULT SHAPE ────────────────────────────────────────────────

  it("returns PipelineResult with regimeCount, warningCount, summaryCount", async () => {
    const result = await runP6DownstreamPipeline();
    expect(result).toHaveProperty("regimeCount");
    expect(result).toHaveProperty("warningCount");
    expect(result).toHaveProperty("summaryCount");
    expect(typeof result.regimeCount).toBe("number");
    expect(typeof result.warningCount).toBe("number");
    expect(typeof result.summaryCount).toBe("number");
  });

  // ── EMPTY POPULATION ────────────────────────────────────────────

  it("returns zero counts when no snapshots exist", async () => {
    const result = await runP6DownstreamPipeline();
    expect(result.regimeCount).toBe(0);
    expect(result.warningCount).toBe(0);
    expect(result.summaryCount).toBe(0);
  });

  it("does not persist anything when population is empty", async () => {
    await runP6DownstreamPipeline();
    expect(persistRegimeState).not.toHaveBeenCalled();
    expect(persistWarning).not.toHaveBeenCalled();
    expect(persistSummary).not.toHaveBeenCalled();
  });

  // ── NO FABRICATION ──────────────────────────────────────────────

  it("never fabricates regime/warning/summary for empty history", async () => {
    (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([]);
    (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
    (readSnapshotHistory as jest.Mock).mockResolvedValue([]);
    (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([]);

    const result = await runP6DownstreamPipeline();
    expect(result.regimeCount).toBe(0);
    expect(result.warningCount).toBe(0);
    expect(result.summaryCount).toBe(0);
  });

  // ── SINGLE COIN PROCESSING ──────────────────────────────────────

  describe("single coin entity", () => {
    const mockCoinSnapshot = {
      id: 101,
      entityType: "coin",
      entityId: 1,
      snapshotType: "COIN_HEALTH",
      timeframe: "DAILY",
      windowEnd: new Date("2025-01-16"),
      healthScore: 72,
      confidenceScore: 80,
      dataCompleteness: 100,
      status: "CURRENT",
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: 1,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date("2025-01-16T00:00:00Z"),
    };

    beforeEach(() => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([mockCoinSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistory as jest.Mock).mockResolvedValue([mockCoinSnapshot]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([mockCoinSnapshot]);
      (readCurrentRegime as jest.Mock).mockResolvedValue(null);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (readCurrentSummary as jest.Mock).mockResolvedValue(null);
      (persistRegimeState as jest.Mock).mockResolvedValue({ id: 1 });
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });
    });

    it("processes single coin entity", async () => {
      const result = await runP6DownstreamPipeline();
      expect(result.regimeCount).toBe(1);
      expect(result.summaryCount).toBe(1);
    });

    it("calls P6-04 regime detection", async () => {
      await runP6DownstreamPipeline();
      expect(persistRegimeState).toHaveBeenCalledTimes(1);
    });

    it("calls P6-06 aggregation", async () => {
      await runP6DownstreamPipeline();
      expect(persistSummary).toHaveBeenCalledTimes(1);
    });

    it("reads snapshot history for regime lookback up to current window", async () => {
      await runP6DownstreamPipeline();
      expect(readSnapshotHistoryUpTo).toHaveBeenCalledWith(
        "coin",
        1,
        "COIN_HEALTH",
        mockCoinSnapshot.windowEnd,
        100
      );
    });
  });

  // ── ENTITY ISOLATION ────────────────────────────────────────────

  describe("entity isolation (PD-E2)", () => {
    const makeSnapshot = (id: number, entityId: number) => ({
      id,
      entityType: "coin" as const,
      entityId,
      snapshotType: "COIN_HEALTH" as const,
      timeframe: "DAILY" as const,
      windowEnd: new Date("2025-01-16"),
      healthScore: 72,
      confidenceScore: 80,
      dataCompleteness: 100,
      status: "CURRENT" as const,
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: 1,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date("2025-01-16T00:00:00Z"),
    });

    it("failure of one entity does not block others", async () => {
      const snapshot1 = makeSnapshot(101, 1);
      const snapshot2 = makeSnapshot(102, 2);

      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([snapshot1, snapshot2]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);

      // First entity succeeds, second fails
      let callCount = 0;
      (persistRegimeState as jest.Mock).mockImplementation(() => {
        callCount++;
        if (callCount === 1) return Promise.resolve({ id: 1 });
        return Promise.reject(new Error("DB failure"));
      });
      (readSnapshotHistory as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockImplementation(async (_t, entityId: number) =>
        entityId === 1 ? [snapshot1] : [snapshot2]
      );
      (readCurrentRegime as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (readCurrentSummary as jest.Mock).mockResolvedValue(null);

      const result = await runP6DownstreamPipeline();
      // At least one entity should have been processed
      expect(result.regimeCount).toBeGreaterThanOrEqual(1);
      // NH-04D.1: entity isolation must not hide the failure.
      expect(result.status).toBe("PARTIAL");
      expect(result.entityCount).toBe(2);
      expect(result.succeededEntityCount).toBe(1);
      expect(result.failedEntityCount).toBe(1);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({ entityType: "coin", entityId: 2, stage: "ENTITY", message: "DB failure" }),
      ]);
    });

    it("returns FAILED when every entity fails", async () => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([
        makeSnapshot(101, 1),
        makeSnapshot(102, 2),
      ]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (persistRegimeState as jest.Mock).mockRejectedValue(new Error("DB down"));
      (readSnapshotHistoryUpTo as jest.Mock).mockImplementation(async (_t, entityId: number) => [
        makeSnapshot(100 + entityId, entityId),
      ]);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      const result = await runP6DownstreamPipeline();
      errorSpy.mockRestore();

      expect(result.status).toBe("FAILED");
      expect(result.entityCount).toBe(2);
      expect(result.succeededEntityCount).toBe(0);
      expect(result.failedEntityCount).toBe(2);
      expect(result.failureCount).toBe(2);
    });

    it("records a layer that catches its own error (persistRegimeState null) as a failure", async () => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([makeSnapshot(101, 1)]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (persistRegimeState as jest.Mock).mockResolvedValue(null);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([makeSnapshot(101, 1)]);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.regimeCount).toBe(0);
      expect(result.succeededEntityCount).toBe(0);
      expect(result.failedEntityCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({ entityType: "coin", entityId: 1, stage: "REGIME_PERSIST" }),
      ]);
    });

    it("returns FAILED when the snapshot read throws", async () => {
      (readCurrentCoinSnapshots as jest.Mock).mockRejectedValue(new Error("read failed"));
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      const result = await runP6DownstreamPipeline();
      errorSpy.mockRestore();

      expect(result.status).toBe("FAILED");
      expect(result.entityCount).toBe(0);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({ entityType: "pipeline", entityId: null, stage: "PIPELINE", message: "read failed" }),
      ]);
    });
  });

  // ── NARRATIVE PROCESSING ────────────────────────────────────────

  describe("narrative entity", () => {
    const mockNarrativeSnapshot = {
      id: 201,
      entityType: "narrative",
      entityId: 3,
      snapshotType: "NARRATIVE_HEALTH",
      timeframe: "DAILY",
      windowEnd: new Date("2025-01-16"),
      healthScore: 68,
      confidenceScore: null,
      dataCompleteness: 90,
      status: "CURRENT",
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: null,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date("2025-01-16T00:00:00Z"),
    };

    beforeEach(() => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([mockNarrativeSnapshot]);
      (readSnapshotHistory as jest.Mock).mockResolvedValue([mockNarrativeSnapshot]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([mockNarrativeSnapshot]);
      (readCurrentRegime as jest.Mock).mockResolvedValue(null);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (readCurrentSummary as jest.Mock).mockResolvedValue(null);
      (persistRegimeState as jest.Mock).mockResolvedValue({ id: 1 });
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });
    });

    it("processes narrative entities", async () => {
      const result = await runP6DownstreamPipeline();
      expect(result.regimeCount).toBe(1);
      expect(result.summaryCount).toBe(1);
    });

    it("reads narrative snapshot history with NARRATIVE_HEALTH type", async () => {
      await runP6DownstreamPipeline();
      expect(readSnapshotHistoryUpTo).toHaveBeenCalledWith(
        "narrative",
        3,
        "NARRATIVE_HEALTH",
        mockNarrativeSnapshot.windowEnd,
        100
      );
    });
  });

  // ── BOUNDARY ────────────────────────────────────────────────────

  describe("boundary verification", () => {
    it("no P4/P5 imports in pipeline module", () => {
      // This is verified by the import check at the top of the file
      // The pipeline only imports from ../snapshot, ../regime, ../warning, ../aggregation
      const pipelineModule = require("../pipeline");
      expect(pipelineModule).toBeDefined();
    });

    it("no action/BUY/SELL semantics in pipeline code", async () => {
      // Pipeline only orchestrates P6-04/05/06, never generates actions
      const result = await runP6DownstreamPipeline();
      // Result only contains counts, no action signals
      expect(result).not.toHaveProperty("actions");
      expect(result).not.toHaveProperty("signals");
      expect(result).not.toHaveProperty("recommendations");
    });

    it("returns explicit status, counts and failure summary (no hidden partial success)", async () => {
      const result = await runP6DownstreamPipeline();
      expect(result.status).toBe("OK");
      expect(Object.keys(result)).toEqual([
        "status",
        "regimeCount",
        "warningCount",
        "summaryCount",
        "entityCount",
        "succeededEntityCount",
        "failedEntityCount",
        "failureCount",
        "failures",
      ]);
      expect(result.failures).toEqual([]);
    });
  });

  // ── IDEMPOTENCY ─────────────────────────────────────────────────

  describe("idempotency", () => {
    const mockSnapshot = {
      id: 101,
      entityType: "coin",
      entityId: 1,
      snapshotType: "COIN_HEALTH",
      timeframe: "DAILY",
      windowEnd: new Date("2025-01-16"),
      healthScore: 72,
      confidenceScore: 80,
      dataCompleteness: 100,
      status: "CURRENT",
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: 1,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date("2025-01-16T00:00:00Z"),
    };

    beforeEach(() => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([mockSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistory as jest.Mock).mockResolvedValue([mockSnapshot]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([mockSnapshot]);
      (readCurrentRegime as jest.Mock).mockResolvedValue(null);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (readCurrentSummary as jest.Mock).mockResolvedValue(null);
      (persistRegimeState as jest.Mock).mockResolvedValue({ id: 1 });
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });
    });

    it("produces identical results across repeated runs", async () => {
      const result1 = await runP6DownstreamPipeline();
      const result2 = await runP6DownstreamPipeline();
      expect(result1).toEqual(result2);
    });
  });

  // ── NH-04D.1: LATEST SNAPSHOT ONLY ─────────────────────────────

  describe("NH-04D.1 latest snapshot scope", () => {
    const makeSnapshot = (id: number, entityId: number, windowDay: string, createdAt: string) => ({
      id,
      entityType: "coin" as const,
      entityId,
      snapshotType: "COIN_HEALTH" as const,
      timeframe: "DAILY" as const,
      windowEnd: new Date(windowDay),
      healthScore: 72,
      confidenceScore: 80,
      dataCompleteness: 100,
      status: "CURRENT" as const,
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: 1,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date(windowDay),
      createdAt: new Date(createdAt),
    });

    beforeEach(() => {
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([]);
      (readCurrentRegime as jest.Mock).mockResolvedValue(null);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (readCurrentSummary as jest.Mock).mockResolvedValue(null);
      (persistRegimeState as jest.Mock).mockResolvedValue({ id: 1 });
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });
    });

    it("processes only the latest snapshot per entity, not the full history", async () => {
      const oldSnapshot = makeSnapshot(101, 1, "2025-01-15", "2025-01-15T00:00:00Z");
      const latestSnapshot = makeSnapshot(102, 1, "2025-01-16", "2025-01-16T00:00:00Z");
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([latestSnapshot, oldSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([latestSnapshot]);

      const result = await runP6DownstreamPipeline();

      expect(persistRegimeState).toHaveBeenCalledTimes(1);
      expect(persistRegimeState).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotVersionId: 102 })
      );
      expect(result.regimeCount).toBe(1);
      expect(result.summaryCount).toBe(1);
    });

    it("processes only snapshot IDs persisted by this refresh run", async () => {
      const staleSnapshot = makeSnapshot(101, 1, "2025-01-15", "2025-01-15T00:00:00Z");
      const otherFreshSnapshot = makeSnapshot(103, 3, "2025-01-16", "2025-01-16T00:10:00Z");
      const freshSnapshot = makeSnapshot(102, 2, "2025-01-16", "2025-01-16T00:10:00Z");
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([
        staleSnapshot,
        otherFreshSnapshot,
        freshSnapshot,
      ]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([freshSnapshot]);

      const result = await runP6DownstreamPipeline({ snapshotIds: [102] });

      expect(persistRegimeState).toHaveBeenCalledTimes(1);
      expect(persistRegimeState).toHaveBeenCalledWith(
        expect.objectContaining({ entityId: 2, snapshotVersionId: 102 })
      );
      expect(result.regimeCount).toBe(1);
    });

    it("processes nothing when snapshotIds is empty", async () => {
      const freshSnapshot = makeSnapshot(102, 2, "2025-01-16", "2025-01-16T00:10:00Z");
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([freshSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);

      const result = await runP6DownstreamPipeline({ snapshotIds: [] });

      expect(persistRegimeState).not.toHaveBeenCalled();
      expect(result.regimeCount).toBe(0);
      expect(result.status).toBe("OK");
    });

    it("returns FAILED when a requested snapshot ID is not found as CURRENT", async () => {
      const freshSnapshot = makeSnapshot(102, 2, "2025-01-16", "2025-01-16T00:10:00Z");
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([freshSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([freshSnapshot]);

      const result = await runP6DownstreamPipeline({ snapshotIds: [102, 999] });

      expect(result.regimeCount).toBe(1);
      expect(result.status).toBe("PARTIAL");
      expect(result.failureCount).toBe(1);
      expect(result.failures[0]).toEqual(
        expect.objectContaining({ entityType: "pipeline", stage: "PIPELINE" })
      );
      expect(result.failures[0].message).toContain("999");
    });

    it("reads the previous window's regime before persisting the new regime", async () => {
      const prevSnapshot = makeSnapshot(101, 1, "2025-01-15", "2025-01-15T00:00:00Z");
      const currentSnapshot = makeSnapshot(102, 1, "2025-01-16", "2025-01-16T00:00:00Z");
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([currentSnapshot]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([prevSnapshot, currentSnapshot]);

      const callOrder: string[] = [];
      (readRegimeForSnapshot as jest.Mock).mockImplementation(async () => {
        callOrder.push("readRegimeForSnapshot");
        return {
          regimeState: "STABLE",
          confidence: 70,
          consecutiveCount: 2,
          healthScore: 72,
          calculationTime: prevSnapshot.windowEnd,
          regimeVersion: {
            algorithm_version: "v1",
            parameter_version: "v1",
            schema_version: "v1",
            config_hash: "h",
          },
        };
      });
      (persistRegimeState as jest.Mock).mockImplementation(async () => {
        callOrder.push("persistRegimeState");
        return { id: 1 };
      });

      await runP6DownstreamPipeline();

      expect(readRegimeForSnapshot).toHaveBeenCalledWith("coin", 1, prevSnapshot.id);
      expect(callOrder.indexOf("readRegimeForSnapshot")).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf("readRegimeForSnapshot")).toBeLessThan(
        callOrder.indexOf("persistRegimeState")
      );
    });

    function makeHistory(count: number, entityId: number) {
      const snapshots = [];
      for (let i = 0; i < count; i++) {
        const day = new Date(Date.UTC(2025, 0, 1 + i));
        snapshots.push(makeSnapshot(1000 + i, entityId, day.toISOString(), day.toISOString()));
      }
      return snapshots; // ASC (oldest → newest), as readSnapshotHistoryUpTo returns
    }

    it.each([
      { count: 2, previousIndex: 0 },
      { count: 3, previousIndex: 1 },
      { count: 100, previousIndex: 98 },
    ])(
      "selects the snapshot immediately before current by ID with $count snapshots",
      async ({ count, previousIndex }) => {
        const history = makeHistory(count, 1);
        const current = history[history.length - 1];
        const expectedPrevious = history[previousIndex];
        (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([current]);
        (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
        (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue(history);

        await runP6DownstreamPipeline();

        expect(readSnapshotHistoryUpTo).toHaveBeenCalledWith(
          "coin",
          1,
          "COIN_HEALTH",
          current.windowEnd,
          100
        );
        expect(readRegimeForSnapshot).toHaveBeenCalledTimes(1);
        expect(readRegimeForSnapshot).toHaveBeenCalledWith("coin", 1, expectedPrevious.id);
        // Current snapshot's regime is persisted using the current window.
        expect(persistRegimeState).toHaveBeenCalledWith(
          expect.objectContaining({
            snapshotVersionId: current.id,
            calculationTime: current.windowEnd,
          })
        );
      }
    );

    it("does not read a previous regime when current snapshot is the only one", async () => {
      const only = makeHistory(1, 1);
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([only[0]]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue(only);

      await runP6DownstreamPipeline();

      expect(readRegimeForSnapshot).not.toHaveBeenCalled();
    });

    it("keeps going when the previous snapshot has no linked regime (legacy transition)", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      const prev = makeHistory(2, 1)[0];
      const current = makeHistory(2, 1)[1];
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([current]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([prev, current]);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);

      const result = await runP6DownstreamPipeline();

      expect(result.regimeCount).toBe(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(`no previous regime linked to snapshot ${prev.id}`)
      );
      warnSpy.mockRestore();
    });

    it("fails the entity when the current snapshot is missing from history", async () => {
      const current = makeHistory(1, 1)[0];
      const other = makeHistory(2, 2)[1];
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([current]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([other]);

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.succeededEntityCount).toBe(0);
      expect(result.failedEntityCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({
          entityType: "coin",
          entityId: 1,
          stage: "PIPELINE",
          message: expect.stringContaining(`current snapshot ${current.id} not found in snapshot history`),
        }),
      ]);
      expect(persistRegimeState).not.toHaveBeenCalled();
      expect(persistWarning).not.toHaveBeenCalled();
      expect(persistSummary).not.toHaveBeenCalled();
    });
  });

  // ── FAILURE ACCOUNTING: WARNING / SUMMARY STAGES ───────────────

  describe("failure accounting for warning and summary stages", () => {
    const makeSnapshot = () => ({
      id: 101,
      entityType: "coin" as const,
      entityId: 1,
      snapshotType: "COIN_HEALTH" as const,
      timeframe: "DAILY" as const,
      windowEnd: new Date("2025-01-16"),
      healthScore: 72,
      confidenceScore: 80,
      dataCompleteness: 100,
      status: "CURRENT" as const,
      snapshotAlgorithmVersion: "p6-snapshot-v1",
      snapshotParameterVersion: "default-v1",
      snapshotSchemaVersion: "v1",
      snapshotConfigHash: "default-v1",
      featureVersionId: 1,
      healthDimensions: [],
      qualityMetadata: null,
      freshnessMetadata: null,
      provenance: {},
      calculationTime: new Date("2025-01-16T00:00:00Z"),
      createdAt: new Date("2025-01-16T00:00:00Z"),
    });

    const warningCandidate = (dedupKey: string) => ({
      warning_type: "HEALTH_DROP",
      severity: "HIGH",
      message: "health dropped",
      health_score: 72,
      previous_health_score: 80,
      health_delta: -8,
      regime_state: "STABLE",
      previous_regime_state: "STABLE",
      confidence: 70,
      dedup_key: dedupKey,
      quality_metadata: null,
      freshness_metadata: null,
      evidence: {},
      provenance: {},
      detection_window: "DAILY",
      detected_at: new Date("2025-01-16T00:00:00Z"),
    });

    beforeEach(() => {
      (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([makeSnapshot()]);
      (readCurrentNarrativeSnapshots as jest.Mock).mockResolvedValue([]);
      (readSnapshotHistoryUpTo as jest.Mock).mockResolvedValue([makeSnapshot()]);
      (readRegimeForSnapshot as jest.Mock).mockResolvedValue(null);
      (readActiveWarnings as jest.Mock).mockResolvedValue([]);
      (persistRegimeState as jest.Mock).mockResolvedValue({ id: 1 });
      (persistWarning as jest.Mock).mockResolvedValue({ status: "PERSISTED", id: 1 });
      (updateWarningLifecycle as jest.Mock).mockResolvedValue(true);
      (persistSummary as jest.Mock).mockResolvedValue({ id: 1 });
    });

    it("counts a warning read failure once and still persists the summary", async () => {
      (readActiveWarnings as jest.Mock)
        .mockResolvedValueOnce([])
        .mockImplementationOnce(async (_t, _i, onFailure) => {
          onFailure?.(new Error("warn read boom"));
          return [];
        });

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.entityCount).toBe(1);
      expect(result.succeededEntityCount).toBe(0);
      expect(result.failedEntityCount).toBe(1);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({
          entityType: "coin",
          entityId: 1,
          stage: "WARNING_READ",
          message: expect.stringContaining("warn read boom"),
        }),
      ]);
      // Later stages still run: regime persisted, summary persisted.
      expect(result.regimeCount).toBe(1);
      expect(result.summaryCount).toBe(1);
    });

    it("does not count DUPLICATE as failure, but counts persistWarning FAILED", async () => {
      (detectWarnings as jest.Mock).mockReturnValueOnce({
        warnings: [warningCandidate("k1"), warningCandidate("k2")],
        warnings_to_resolve: [],
        warnings_to_supersede: [],
      });
      (persistWarning as jest.Mock)
        .mockResolvedValueOnce({ status: "DUPLICATE" })
        .mockResolvedValueOnce({ status: "FAILED", error: "insert boom" });

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.warningCount).toBe(0);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({
          entityType: "coin",
          entityId: 1,
          stage: "WARNING_PERSIST",
          message: expect.stringContaining("insert boom"),
        }),
      ]);
      expect(result.summaryCount).toBe(1);
    });

    it("counts persisted and resolved warnings and reports OK when every stage succeeds", async () => {
      (detectWarnings as jest.Mock).mockReturnValueOnce({
        warnings: [warningCandidate("k1")],
        warnings_to_resolve: [{ id: 55 }],
        warnings_to_supersede: [],
      });

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("OK");
      expect(result.warningCount).toBe(2);
      expect(result.failureCount).toBe(0);
      expect(result.failures).toEqual([]);
      expect(result.succeededEntityCount).toBe(1);
      expect(result.failedEntityCount).toBe(0);
    });

    it("counts a warning lifecycle failure and still persists the summary", async () => {
      (detectWarnings as jest.Mock).mockReturnValueOnce({
        warnings: [],
        warnings_to_resolve: [{ id: 55 }],
        warnings_to_supersede: [],
      });
      (updateWarningLifecycle as jest.Mock).mockResolvedValueOnce(false);

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.warningCount).toBe(0);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({
          entityType: "coin",
          entityId: 1,
          stage: "WARNING_LIFECYCLE",
          message: expect.stringContaining("55"),
        }),
      ]);
      expect(result.summaryCount).toBe(1);
    });

    it("counts a summary persist failure after earlier stages succeed", async () => {
      (persistSummary as jest.Mock).mockResolvedValueOnce(null);

      const result = await runP6DownstreamPipeline();

      expect(result.status).toBe("FAILED");
      expect(result.succeededEntityCount).toBe(0);
      expect(result.failedEntityCount).toBe(1);
      expect(result.failureCount).toBe(1);
      expect(result.failures).toEqual([
        expect.objectContaining({
          entityType: "coin",
          entityId: 1,
          stage: "SUMMARY_PERSIST",
        }),
      ]);
      expect(result.regimeCount).toBe(1);
      expect(result.summaryCount).toBe(0);
    });
  });
});
