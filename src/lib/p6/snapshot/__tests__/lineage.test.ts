/**
 * NH-04C.2 — Feature lineage ID boundary (service → persistence).
 *
 * Verifies both sides of the P6 snapshot lineage:
 * - p6_snapshots.feature_version_id (passed as p6FeatureVersionId)
 * - provenance.input_features[0].feature_p6_version_id
 */

import { buildCoinSnapshotInputs } from "@/lib/refresh/steps/snapshot";
import { runSnapshotGeneration } from "../service";
import { SNAPSHOT_V1_VERSION, toP6FeatureVersionId } from "../types";
import type { CoinSnapshotInput } from "../types";
import { persistCoinSnapshot } from "../persistence";

jest.mock("@/db", () => ({ db: {} }));
jest.mock("@/db/schema", () => ({ coinMetrics: {} }));
jest.mock("../persistence", () => ({
  persistCoinSnapshot: jest.fn().mockResolvedValue({ id: 1, status: "CURRENT" }),
  persistNarrativeSnapshot: jest.fn().mockResolvedValue({ id: 1, status: "CURRENT" }),
  readCurrentCoinSnapshots: jest.fn().mockResolvedValue([]),
}));

const version = { ...SNAPSHOT_V1_VERSION };
const calcTime = new Date("2026-08-25T12:00:00Z");

function featureRow(versionId: number | null) {
  return {
    coinId: 36,
    id: 501,
    trendScore: 80,
    volumeScore: 70,
    momentumScore: 60,
    derivativeScore: 60,
    confidenceScore: 0.9,
    dataCompleteness: 1,
    versionId,
  };
}

type PersistedCoinSnapshot = {
  p6FeatureVersionId: unknown;
  provenance: {
    input_features: Array<{ feature_p6_version_id: unknown; feature_id: unknown }>;
  };
};

async function persistOnce(input: CoinSnapshotInput) {
  (persistCoinSnapshot as jest.Mock).mockClear();
  await runSnapshotGeneration(calcTime, SNAPSHOT_V1_VERSION, [input], []);
  const calls = (persistCoinSnapshot as jest.Mock).mock.calls;
  expect(calls).toHaveLength(1);
  return calls[0][0] as PersistedCoinSnapshot;
}

describe("NH-04C.2 service → persistence lineage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (persistCoinSnapshot as jest.Mock).mockResolvedValue({ id: 1, status: "CURRENT" });
    (persistCoinSnapshot as jest.Mock).mockClear();
  });

  it("legacy feature_versions.id = 1 with P6 id = 1 present: both sides stay null", async () => {
    const [input] = buildCoinSnapshotInputs([featureRow(1)], version);
    expect(input.p6_feature_version_id).toBeNull();

    const persisted = await persistOnce(input);
    expect(persisted.p6FeatureVersionId).toBeNull();
    expect(persisted.provenance.input_features[0].feature_p6_version_id).toBeNull();
    expect(persisted.provenance.input_features[0].feature_id).toBe(501);
  });

  it("legacy feature_versions.id = 7 without a P6 version: both sides stay null", async () => {
    const [input] = buildCoinSnapshotInputs([featureRow(7)], version);
    expect(input.p6_feature_version_id).toBeNull();

    const persisted = await persistOnce(input);
    expect(persisted.p6FeatureVersionId).toBeNull();
    expect(persisted.provenance.input_features[0].feature_p6_version_id).toBeNull();
  });

  it("valid P6 feature version id from an explicit P6 source reaches both sides", async () => {
    // toP6FeatureVersionId is the only accepted source of type P6FeatureVersionId.
    const [base] = buildCoinSnapshotInputs([featureRow(1)], version);
    const input: CoinSnapshotInput = {
      ...base,
      p6_feature_version_id: toP6FeatureVersionId(1),
    };

    const persisted = await persistOnce(input);
    expect(persisted.p6FeatureVersionId).toBe(1);
    expect(persisted.provenance.input_features[0].feature_p6_version_id).toBe(1);
  });

  it("plain legacy number cannot be assigned to p6_feature_version_id (type boundary)", () => {
    const legacyVersionId = 1;
    const input: CoinSnapshotInput = {
      ...buildCoinSnapshotInputs([featureRow(1)], version)[0],
      // @ts-expect-error legacy feature_versions.id must not be assignable to P6FeatureVersionId
      p6_feature_version_id: legacyVersionId,
    };
    expect(input.p6_feature_version_id).toBe(1);
  });
});
