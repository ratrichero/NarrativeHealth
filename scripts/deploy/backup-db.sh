#!/usr/bin/env bash
# Backup Postgres cho NarrativeHealth — chạy bằng cron trên VPS.
#
#   DATABASE_URL=postgres://... ./scripts/deploy/backup-db.sh
#
# Env tuỳ chọn:
#   BACKUP_DIR     thư mục lưu (mặc định /var/backups/narrative-health)
#   KEEP_DAYS      số ngày giữ (mặc định 14)
#   BACKUP_REMOTE  đích rclone, ví dụ "r2:narrative-health-backups" (tuỳ chọn)
#
# Soft-delete trong DB không thay được backup: một migration sai hoặc DELETE
# nhầm ở tầng SQL là mất thật. Script fail-fast và verify dump đọc được.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/narrative-health}"
KEEP_DAYS="${KEEP_DAYS:-14}"

command -v pg_dump >/dev/null || { echo "pg_dump not found" >&2; exit 1; }
mkdir -p "$BACKUP_DIR"

# FastAPI uses SQLAlchemy URLs (postgresql+asyncpg://); pg_dump only accepts
# plain postgresql://. Strip the driver suffix so one .env works for both.
PG_URL="${DATABASE_URL//+asyncpg/}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$BACKUP_DIR/narrative-health-$stamp.dump"

pg_dump --format=custom --no-owner --no-privileges --file="$file" "$PG_URL"
pg_restore --list "$file" >/dev/null

find "$BACKUP_DIR" -maxdepth 1 -name 'narrative-health-*.dump' -type f -mtime "+$KEEP_DAYS" -print -delete

if [ -n "${BACKUP_REMOTE:-}" ]; then
  if command -v rclone >/dev/null; then
    rclone copy "$file" "$BACKUP_REMOTE/"
  else
    echo "BACKUP_REMOTE set but rclone is not installed — backup chỉ nằm trên VPS" >&2
  fi
fi

printf 'backup ok: %s (%s)\n' "$file" "$(du -h "$file" | cut -f1)"
