-- Migration: 0041_auth_hardening.sql
-- AUTH-REVOKE + AUTH-RATE (audit 2026-11-30)
--
-- 1. `session_version` trên users/admin_users: JWT mang `ver`, đổi mật khẩu
--    hoặc vô hiệu hoá tài khoản làm phiên cũ chết ngay thay vì sống 24h.
-- 2. `rate_limits`: bộ đếm login/register dùng chung, sống qua restart và qua
--    nhiều instance (thay cho Map trong RAM).
--
-- Idempotent: IF NOT EXISTS.

ALTER TABLE users       ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rate_limits (
  key           varchar(200) PRIMARY KEY,
  window_start  timestamptz  NOT NULL DEFAULT now(),
  count         integer      NOT NULL DEFAULT 0
);

-- Dọn bộ đếm cũ (> 1 ngày) để bảng không phình vô hạn.
CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_start);
