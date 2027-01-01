-- Migration: 0051_p6_regime_snapshot_version_index.sql
-- NH-04D.1.1: additive index for readRegimeForSnapshot (snapshot lineage).
--
-- readRegimeForSnapshot filters p6_regime_states by snapshot_version_id plus
-- entity_type, entity_id, regime_type and orders by status (CURRENT first),
-- calculation_time DESC, id DESC. The existing p6_regime_entity_idx starts
-- with (entity_type, entity_id, regime_type), so PostgreSQL had to scan all
-- historical regime rows of an entity (15k-25k rows) and filter by snapshot.
-- This partial index puts snapshot_version_id first.
--
-- Single statement on purpose: CREATE INDEX CONCURRENTLY cannot run inside a
-- transaction block. scripts/migrate-raw.ts runs single-statement files that
-- contain CONCURRENTLY directly on one connection with statement_timeout = 0.
-- Idempotent; no data change, no backfill.

CREATE INDEX CONCURRENTLY IF NOT EXISTS p6_regime_snapshot_version_idx
ON p6_regime_states (
  snapshot_version_id,
  entity_type,
  entity_id,
  regime_type,
  calculation_time DESC,
  id DESC
)
WHERE snapshot_version_id IS NOT NULL;
