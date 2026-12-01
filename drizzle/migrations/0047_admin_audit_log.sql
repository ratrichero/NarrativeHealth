-- Admin audit log for soft-delete / restore / bulk actions.
-- Idempotent: scripts/migrate-raw.ts applies every file in sorted order and
-- records a hash, so re-running this file must be a no-op.
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id SERIAL PRIMARY KEY,
  action VARCHAR(50) NOT NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id INTEGER,
  actor VARCHAR(100) NOT NULL DEFAULT 'admin',
  detail JSONB,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_audit_log_created_at_idx
  ON admin_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS admin_audit_log_entity_idx
  ON admin_audit_log (entity_type, entity_id);
