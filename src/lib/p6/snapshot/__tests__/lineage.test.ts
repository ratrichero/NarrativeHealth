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
import {
  persistCoinSnapshot,
  persistNarrativeSnapshot,
  readCurrentCoinSnapshots,
} from "../persistence";
import { generateNarrativeSnapshot } from "../narrative-snapshot";

jest.mock("@/db", () => ({
  db: {
    select: jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn(() => ({
          orderBy: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
        })),
      })),
    })),
  },
}));
jest.mock("@/db/schema", () => ({ coinMetrics: {} }));
jest.mock("../persistence", () => ({
  persistCoinSnapshot: jest.fn().mockResolvedValue({ id: 1, status: "CURRENT" }),
  persistNarrativeSnapshot: jest.fn().mockResolvedValue({ id: 1, status: "CURRENT" }),
  readCurrentCoinSnapshots: jest.fn().mockResolvedValue([]),
}));
jest.mock("../narrative-snapshot", () => {
  const actual = jest.requireActual("../narrative-snapshot");
  return { ...actual, generateNarrativeSnapshot: jest.fn(actual.generateNarrativeSnapshot) };
});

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

describe("NH-04D.1 persistedSnapshotIds", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (persistCoinSnapshot as jest.Mock).mockReset();
    (persistNarrativeSnapshot as jest.Mock).mockReset();
    (readCurrentCoinSnapshots as jest.Mock).mockReset();
  });

  it("contains only successfully persisted coin/narrative IDs, coins first", async () => {
    (persistCoinSnapshot as jest.Mock)
      .mockResolvedValueOnce({ id: 101, status: "CURRENT" })
      .mockResolvedValueOnce(null);
    (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([
      { entityId: 36, id: 900, healthScore: 70, qualityMetadata: null },
    ]);
    (persistNarrativeSnapshot as jest.Mock).mockResolvedValueOnce({
      id: 201,
      status: "CURRENT",
    });

    const [input] = buildCoinSnapshotInputs([featureRow(1)], version);
    const result = await runSnapshotGeneration(
      calcTime,
      SNAPSHOT_V1_VERSION,
      [input, input],
      [{ entityId: 3, narrativeName: "AI", members: [{ coin_id: 36, coin_symbol: "BTC" }] }]
    );

    expect(result.persistedSnapshotIds).toEqual([101, 201]);
    expect(result.coinSnapshotsPersisted).toBe(1);
    expect(result.coinSnapshotPersistenceFailed).toBe(1);
    expect(result.narrativeSnapshotsPersisted).toBe(1);
  });

  it("omits IDs from failed persistence calls", async () => {
    (persistCoinSnapshot as jest.Mock).mockResolvedValue(null);
    (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([]);
    (persistNarrativeSnapshot as jest.Mock).mockResolvedValue(null);

    const [input] = buildCoinSnapshotInputs([featureRow(1)], version);
    const result = await runSnapshotGeneration(
      calcTime,
      SNAPSHOT_V1_VERSION,
      [input],
      [{ entityId: 3, narrativeName: "AI", members: [{ coin_id: 36, coin_symbol: "BTC" }] }]
    );

    expect(result.persistedSnapshotIds).toEqual([]);
    expect(result.coinSnapshotPersistenceFailed).toBe(1);
    expect(result.narrativeSnapshotPersistenceFailed).toBe(1);
  });

  it("keeps persisted coin IDs when the narrative phase throws", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    (persistCoinSnapshot as jest.Mock).mockResolvedValue({ id: 101, status: "CURRENT" });
    (readCurrentCoinSnapshots as jest.Mock).mockRejectedValue(new Error("DB read failed"));

    const [input] = buildCoinSnapshotInputs([featureRow(1)], version);
    const result = await runSnapshotGeneration(
      calcTime,
      SNAPSHOT_V1_VERSION,
      [input],
      [
        { entityId: 3, narrativeName: "AI", members: [{ coin_id: 36, coin_symbol: "BTC" }] },
        { entityId: 4, narrativeName: "DeFi", members: [{ coin_id: 36, coin_symbol: "BTC" }] },
      ]
    );
    errorSpy.mockRestore();

    expect(result.persistedSnapshotIds).toEqual([101]);
    expect(result.coinSnapshotsPersisted).toBe(1);
    expect(result.narrativeSnapshotPersistenceFailed).toBe(2);
    expect(persistNarrativeSnapshot).not.toHaveBeenCalled();
  });

  it("counts narratives not reached when the loop throws after one narrative persisted", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const actual = jest.requireActual("../narrative-snapshot").generateNarrativeSnapshot;
    (generateNarrativeSnapshot as jest.Mock)
      .mockImplementationOnce((...args: Parameters<typeof actual>) => actual(...args))
      .mockImplementationOnce(() => {
        throw new Error("generate failed");
      });
    (persistCoinSnapshot as jest.Mock).mockResolvedValue({ id: 101, status: "CURRENT" });
    (readCurrentCoinSnapshots as jest.Mock).mockResolvedValue([
      { entityId: 36, id: 900, healthScore: 70, qualityMetadata: null },
    ]);
    (persistNarrativeSnapshot as jest.Mock).mockResolvedValue({ id: 201, status: "CURRENT" });

    const [input] = buildCoinSnapshotInputs([featureRow(1)], version);
    const result = await runSnapshotGeneration(
      calcTime,
      SNAPSHOT_V1_VERSION,
      [input],
      [
        { entityId: 3, narrativeName: "AI", members: [{ coin_id: 36, coin_symbol: "BTC" }] },
        { entityId: 4, narrativeName: "DeFi", members: [{ coin_id: 36, coin_symbol: "BTC" }] },
      ]
    );
    errorSpy.mockRestore();

    expect(result.persistedSnapshotIds).toEqual([101, 201]);
    expect(result.narrativeSnapshotsGenerated).toBe(1);
    expect(result.narrativeSnapshotsPersisted).toBe(1);
    expect(result.narrativeSnapshotPersistenceFailed).toBe(1);
    expect(persistNarrativeSnapshot).toHaveBeenCalledTimes(1);
  });
});
