import { describe, expect, it } from "@jest/globals";
import {
  buildCoinSnapshotInputs,
  computeSnapshotHealthScore,
  SNAPSHOT_NEUTRAL_SCORE,
} from "../steps/snapshot";

const version = {
  algorithm_version: "p6-snapshot-v1",
  parameter_version: "default-v1",
  schema_version: "v1",
  config_hash: "default-v1",
};

describe("computeSnapshotHealthScore", () => {
  it("tính trung bình các dimension có giá trị", () => {
    expect(computeSnapshotHealthScore([80, 90, null, 70])).toBe(80);
  });

  it("làm tròn 2 chữ số", () => {
    expect(computeSnapshotHealthScore([75, 90])).toBe(82.5);
    expect(computeSnapshotHealthScore([70, 71, 71])).toBe(70.67);
  });

  it("không có dimension nào → điểm trung tính", () => {
    expect(computeSnapshotHealthScore([null, undefined])).toBe(SNAPSHOT_NEUTRAL_SCORE);
  });
});

describe("buildCoinSnapshotInputs", () => {
  it("map đủ trường từ feature row và gắn version snapshot", () => {
    const inputs = buildCoinSnapshotInputs(
      [
        {
          coinId: 36,
          id: 501,
          trendScore: 80,
          volumeScore: 70,
          momentumScore: null,
          derivativeScore: 60,
          confidenceScore: 0.9,
          dataCompleteness: 1,
          versionId: 3,
        },
      ],
      version
    );

    expect(inputs).toEqual([
      {
        entity_id: 36,
        health_score: 70,
        trend_score: 80,
        volume_score: 70,
        momentum_score: null,
        derivative_score: 60,
        confidence_score: 0.9,
        data_completeness: 1,
        feature_record_id: 501,
        p6_feature_version_id: null,
        feature_algorithm_version: "p6-snapshot-v1",
        feature_parameter_version: "default-v1",
        feature_schema_version: "v1",
        feature_config_hash: "default-v1",
        quality_metadata: null,
        freshness_metadata: null,
        feature_provenance: null,
      },
    ]);
  });

  it("feature toàn null vẫn tạo input với health_score trung tính", () => {
    const [input] = buildCoinSnapshotInputs(
      [
        {
          coinId: 1,
          id: 2,
          trendScore: null,
          volumeScore: null,
          momentumScore: null,
          derivativeScore: null,
          confidenceScore: null,
          dataCompleteness: null,
          versionId: null,
        },
      ],
      version
    );
    expect(input.health_score).toBe(SNAPSHOT_NEUTRAL_SCORE);
  });

  it("không copy legacy versionId = 1 vào p6_feature_version_id dù P6 id 1 tồn tại", () => {
    const [input] = buildCoinSnapshotInputs(
      [
        {
          coinId: 36,
          id: 501,
          trendScore: 80,
          volumeScore: 70,
          momentumScore: 60,
          derivativeScore: 60,
          confidenceScore: 0.9,
          dataCompleteness: 1,
          versionId: 1,
        },
      ],
      version
    );

    expect(input.p6_feature_version_id).toBeNull();
    expect(input.feature_record_id).toBe(501);
  });

  it("legacy versionId khác null, không có P6 version tương ứng, vẫn để null", () => {
    const [input] = buildCoinSnapshotInputs(
      [
        {
          coinId: 36,
          id: 501,
          trendScore: 80,
          volumeScore: 70,
          momentumScore: 60,
          derivativeScore: 60,
          confidenceScore: 0.9,
          dataCompleteness: 1,
          versionId: 7,
        },
      ],
      version
    );

    expect(input.p6_feature_version_id).toBeNull();
  });
});
