-- ADR-0001 triggers + read-only watchlist share links.
-- Idempotent: scripts/migrate-raw.ts applies every file in sorted order and
-- records a hash, so re-running this file must be a no-op.

CREATE TABLE IF NOT EXISTS product_events (
  id bigserial PRIMARY KEY,
  name varchar(64) NOT NULL,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_events_name_created_idx
  ON product_events (name, created_at);

CREATE TABLE IF NOT EXISTS watchlist_shares (
  id serial PRIMARY KEY,
  token_hash varchar(64) NOT NULL,
  created_by varchar(50),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS watchlist_shares_token_hash_unique
  ON watchlist_shares (token_hash);
