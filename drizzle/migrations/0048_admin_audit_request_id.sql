-- REQUEST-ID: nối `admin_audit_log` với structured log / access log của cùng
-- request. Cột nullable để row cũ và caller ngoài HTTP vẫn ghi được.
-- Idempotent: scripts/migrate-raw.ts áp mọi file theo thứ tự và ghi hash, nên
-- chạy lại file này phải là no-op.
ALTER TABLE admin_audit_log ADD COLUMN IF NOT EXISTS request_id VARCHAR(128);

CREATE INDEX IF NOT EXISTS admin_audit_log_request_id_idx
  ON admin_audit_log (request_id);
