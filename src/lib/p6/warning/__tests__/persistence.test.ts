/**
 * NH-04D.1 — Warning persistence dedup tests.
 *
 * Verifies:
 * - insert uses ON CONFLICT DO NOTHING targeting the dedup_key unique index
 * - duplicate dedup_key is a silent DUPLICATE result (no error log)
 * - non-conflict DB errors return FAILED and are logged
 */

const insertMock = jest.fn();

jest.mock("@/db", () => ({ db: { insert: insertMock } }));

import { p6Warnings } from "@/db/schema";
import { persistWarning, type PersistWarningInput } from "../persistence";

const input: PersistWarningInput = {
  entityType: "coin",
  entityId: 242,
  warningType: "HEALTH_IMPROVEMENT",
  severity: "MEDIUM",
  lifecycle: "ACTIVE",
  message: "improvement",
  healthScore: 70,
  previousHealthScore: 60,
  healthDelta: 10,
  regimeState: "STABLE",
  previousRegimeState: "WEAK",
  confidence: 80,
  dedupKey: "coin:242:HEALTH_IMPROVEMENT:2026-10-12T00:00:00.000Z",
  qualityMetadata: null,
  freshnessMetadata: null,
  evidence: null,
  version: {
    algorithm_version: "v1",
    parameter_version: "v1",
    schema_version: "v1",
    config_hash: "hash",
  },
  provenance: {} as PersistWarningInput["provenance"],
  detectionWindow: new Date("2026-10-12T00:00:00Z"),
  detectedAt: new Date("2026-10-12T00:00:00Z"),
  effectiveFrom: new Date("2026-10-12T00:00:00Z"),
};

describe("NH-04D.1 persistWarning dedup", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("uses ON CONFLICT DO NOTHING on dedup_key and treats conflict as a silent no-op", async () => {
    const returning = jest.fn().mockResolvedValue([]);
    const onConflictDoNothing = jest.fn(() => ({ returning }));
    insertMock.mockReturnValue({
      values: jest.fn(() => ({ onConflictDoNothing })),
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const result = await persistWarning(input);

    expect(result).toEqual({ status: "DUPLICATE" });
    expect(onConflictDoNothing).toHaveBeenCalledWith({ target: p6Warnings.dedupKey });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("returns the inserted id when no conflict occurs", async () => {
    const returning = jest.fn().mockResolvedValue([{ id: 33 }]);
    const onConflictDoNothing = jest.fn(() => ({ returning }));
    insertMock.mockReturnValue({
      values: jest.fn(() => ({ onConflictDoNothing })),
    });

    const result = await persistWarning(input);

    expect(result).toEqual({ status: "PERSISTED", id: 33 });
  });

  it("still logs and returns FAILED for non-conflict DB errors", async () => {
    insertMock.mockReturnValue({
      values: jest.fn(() => ({
        onConflictDoNothing: jest.fn(() => ({
          returning: jest.fn().mockRejectedValue(new Error("connection lost")),
        })),
      })),
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const result = await persistWarning(input);

    expect(result).toEqual({ status: "FAILED", error: "connection lost" });
    expect(errorSpy).toHaveBeenCalledWith(
      "[P6-Warning] Persistence failure:",
      expect.any(Error)
    );
    errorSpy.mockRestore();
  });
});
