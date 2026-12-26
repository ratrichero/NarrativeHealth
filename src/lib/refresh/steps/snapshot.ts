/**
 * Refresh step 4 — build P6 coin snapshot inputs from persisted features.
 */

import type { CoinSnapshotInput } from "@/lib/p6/snapshot/types";

export const SNAPSHOT_NEUTRAL_SCORE = 50;

export interface FeatureSnapshotRow {
  coinId: number;
  id: number;
  trendScore: number | null;
  volumeScore: number | null;
  momentumScore: number | null;
  derivativeScore: number | null;
  confidenceScore: number | null;
  dataCompleteness: number | null;
  versionId: number | null;
}

export interface SnapshotVersionLike {
  algorithm_version: string;
  parameter_version: string;
  schema_version: string;
  config_hash: string;
}

export function computeSnapshotHealthScore(
  scores: Array<number | null | undefined>
): number {
  const present = scores.filter((score): score is number => score !== null && score !== undefined);
  if (present.length === 0) return SNAPSHOT_NEUTRAL_SCORE;
  return Math.round((present.reduce((sum, score) => sum + score, 0) / present.length) * 100) / 100;
}

export function buildCoinSnapshotInputs(
  features: FeatureSnapshotRow[],
  version: SnapshotVersionLike
): CoinSnapshotInput[] {
  return features.map((feature) => {
    const trend = feature.trendScore ?? null;
    const volume = feature.volumeScore ?? null;
    const momentum = feature.momentumScore ?? null;
    const derivative = feature.derivativeScore ?? null;
    return {
      entity_id: feature.coinId,
      health_score: computeSnapshotHealthScore([trend, volume, momentum, derivative]),
      trend_score: trend,
      volume_score: volume,
      momentum_score: momentum,
      derivative_score: derivative,
      confidence_score: feature.confidenceScore ?? null,
      data_completeness: feature.dataCompleteness ?? null,
      feature_record_id: feature.id,
      // NH-04C.2: p6_feature_version_id is p6_feature_versions.id only.
      // Native P6 feature engine is not active; legacy feature row versionId
      // (feature_versions.id) must never be copied here, even when IDs match.
      p6_feature_version_id: null,
      feature_algorithm_version: version.algorithm_version,
      feature_parameter_version: version.parameter_version,
      feature_schema_version: version.schema_version,
      feature_config_hash: version.config_hash,
      quality_metadata: null,
      freshness_metadata: null,
      feature_provenance: null,
    };
  });
}
