-- 0049_chat_quota_usage.sql
-- CHAT-QUOTA: daily LLM budget per client key, stored in Postgres so restarts
-- and multiple instances keep the same counters. `quota_key` is `ip:<addr>`
-- when the client IP is trusted, otherwise `cookie:<signed id>`.
CREATE TABLE IF NOT EXISTS chat_quota_usage (
  quota_key VARCHAR(200) NOT NULL,
  day DATE NOT NULL,
  turns INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (quota_key, day)
);

CREATE INDEX IF NOT EXISTS chat_quota_usage_day_idx ON chat_quota_usage (day);
