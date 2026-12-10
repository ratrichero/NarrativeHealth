-- Rollback for 0048. Manual use only: the app reads request_id when it writes
-- and filters audit rows, so run this only after code no longer uses the column.
-- Dropping the column discards the link between audit rows and request logs;
-- rows themselves, and the rest of admin_audit_log, are kept.
DROP INDEX IF EXISTS admin_audit_log_request_id_idx;
ALTER TABLE admin_audit_log DROP COLUMN IF EXISTS request_id;
