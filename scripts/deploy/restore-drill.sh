#!/usr/bin/env bash
# Restore drill: restore the newest backup into a scratch database and verify
# core tables are readable. Never touches the production database.
#
#   DATABASE_URL=postgres://... ./scripts/deploy/restore-drill.sh
#   ./scripts/deploy/restore-drill.sh --dry-run    # in kế hoạch, không đụng vào DB
#
# Env:
#   BACKUP_DIR              thư mục chứa narrative-health-*.dump
#   DRILL_DATABASE          tên database tạm (mặc định narrative_health_drill)
#   RESTORE_DRILL_CONFIRM   đặt bằng đúng tên database tạm để bỏ qua câu hỏi
#                           xác nhận (bắt buộc khi chạy không tương tác / cron)
#   RESTORE_DRILL_ALLOW_NON_SCRATCH_NAME
#                           đặt bằng đúng tên database tạm để cho phép tên không
#                           chứa drill/scratch/test/tmp (mặc định bị từ chối)
#
# Chốt an toàn: script từ chối chạy khi DRILL_DATABASE trùng database trong
# DATABASE_URL (không phân biệt hoa thường), khi tên không phải dạng database
# tạm, hoặc khi chưa có xác nhận rõ ràng. Lệnh DROP/CREATE chỉ nhắm vào
# DRILL_DATABASE sau khi đã kiểm tra, và sau khi CREATE còn đối chiếu lại
# current_database() trước khi restore.
set -euo pipefail

DRY_RUN=0

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "tham số không hợp lệ: $arg (dùng --dry-run hoặc --help)" >&2; exit 2 ;;
  esac
done

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/narrative-health}"
DRILL_DATABASE="${DRILL_DATABASE:-narrative_health_drill}"

die() { echo "restore drill: $*" >&2; exit 1; }

# --- Parse DATABASE_URL -------------------------------------------------------
# Tách query string (?sslmode=...) để không làm hỏng URL khi cắt phần path.
url_nq="${DATABASE_URL%%\?*}"
query=""
if [ "$url_nq" != "$DATABASE_URL" ]; then
  query="?${DATABASE_URL#*\?}"
fi

case "$url_nq" in
  *://*) ;;
  *) die "DATABASE_URL không phải URL postgres hợp lệ" ;;
esac

rest="${url_nq#*://}"
case "$rest" in
  */*) ;;
  *) die "DATABASE_URL thiếu tên database" ;;
esac
PROD_DATABASE="${rest#*/}"
PROD_DATABASE="${PROD_DATABASE%%/*}"
[ -n "$PROD_DATABASE" ] || die "DATABASE_URL thiếu tên database"

base="${url_nq%/*}"
admin_url="$base/postgres$query"
target_url="$base/$DRILL_DATABASE$query"

# --- Guard 1: không bao giờ trùng database production ------------------------
# So sánh không phân biệt hoa thường: Postgres fold tên không quote về lowercase,
# nên 'Narrative_Health' và 'narrative_health' là cùng một database.
lower_prod="$(printf '%s' "$PROD_DATABASE" | tr '[:upper:]' '[:lower:]')"
lower_drill="$(printf '%s' "$DRILL_DATABASE" | tr '[:upper:]' '[:lower:]')"
if [ "$lower_prod" = "$lower_drill" ]; then
  die "DRILL_DATABASE='$DRILL_DATABASE' trùng database trong DATABASE_URL ('$PROD_DATABASE') — từ chối drop/create database production"
fi

# --- Guard 2: tên database tạm hợp lệ ----------------------------------------
[[ "$DRILL_DATABASE" =~ ^[a-z][a-z0-9_]{2,62}$ ]] \
  || die "DRILL_DATABASE='$DRILL_DATABASE' không hợp lệ (chỉ [a-z0-9_], bắt đầu bằng chữ, 3-63 ký tự)"

case "$DRILL_DATABASE" in
  postgres|template0|template1)
    die "DRILL_DATABASE='$DRILL_DATABASE' là database hệ thống, không dùng làm database tạm" ;;
esac

case "$DRILL_DATABASE" in
  *drill*|*scratch*|*test*|*tmp*|*temp*) ;;
  *)
    [ "${RESTORE_DRILL_ALLOW_NON_SCRATCH_NAME:-}" = "$DRILL_DATABASE" ] \
      || die "DRILL_DATABASE='$DRILL_DATABASE' không giống database tạm (cần chứa drill/scratch/test/tmp). Nếu chắc chắn, đặt RESTORE_DRILL_ALLOW_NON_SCRATCH_NAME=$DRILL_DATABASE"
    ;;
esac

# Credentials không được lọt vào log.
base_redacted="$(printf '%s' "$base" | sed -E 's#^([a-zA-Z][a-zA-Z0-9+.-]*://)[^@/]*@#\1***@#')"

echo "drill: production database (chỉ đọc): $PROD_DATABASE"
echo "drill: scratch database (sẽ drop/create): $DRILL_DATABASE"

# --- Guard 3: xác nhận rõ ràng ------------------------------------------------
if [ "${RESTORE_DRILL_CONFIRM:-}" = "$DRILL_DATABASE" ]; then
  echo "drill: đã xác nhận qua RESTORE_DRILL_CONFIRM"
elif [ -t 0 ]; then
  printf 'Gõ đúng tên database tạm (%s) để drop/create nó: ' "$DRILL_DATABASE" >&2
  read -r answer || die "không đọc được xác nhận"
  [ "$answer" = "$DRILL_DATABASE" ] \
    || die "xác nhận không khớp ('$answer') — không thay đổi gì"
else
  die "cần xác nhận: đặt RESTORE_DRILL_CONFIRM=$DRILL_DATABASE khi chạy không tương tác"
fi

# --- Backup file --------------------------------------------------------------
[ -d "$BACKUP_DIR" ] || die "BACKUP_DIR không tồn tại: $BACKUP_DIR"
file="$(find "$BACKUP_DIR" -maxdepth 1 -name 'narrative-health-*.dump' -type f | sort | tail -n1)"
[ -n "$file" ] || die "no backup found in $BACKUP_DIR"
echo "drill: restoring $file"

if [ "$DRY_RUN" = 1 ]; then
  echo "--- dry-run: không thực hiện lệnh nào ---"
  echo "would run: DROP DATABASE IF EXISTS \"$DRILL_DATABASE\"   (qua $base_redacted/postgres)"
  echo "would run: CREATE DATABASE \"$DRILL_DATABASE\""
  echo "would run: pg_restore --no-owner --no-privileges --exit-on-error -d <drill> $file"
  echo "would run: đếm coins/narratives/health_scores/admin_audit_log"
  echo "would run: DROP DATABASE \"$DRILL_DATABASE\""
  echo "dry-run OK"
  exit 0
fi

command -v pg_restore >/dev/null || die "pg_restore not found"
command -v psql >/dev/null || die "psql not found"

created=0
cleanup() {
  if [ "$created" = 1 ]; then
    psql "$admin_url" -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS \"$DRILL_DATABASE\"" >/dev/null || true
  fi
}
trap cleanup EXIT

psql "$admin_url" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DRILL_DATABASE\""
psql "$admin_url" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DRILL_DATABASE\""
created=1

actual="$(psql "$target_url" -At -v ON_ERROR_STOP=1 -c 'select current_database()')"
[ "$actual" = "$DRILL_DATABASE" ] \
  || die "kết nối đang trỏ tới '$actual', không phải '$DRILL_DATABASE' — dừng trước khi restore"

pg_restore --no-owner --no-privileges --exit-on-error -d "$target_url" "$file"

counts="$(psql "$target_url" -At -v ON_ERROR_STOP=1 -c "
  select 'coins=' || count(*) from coins
  union all select 'narratives=' || count(*) from narratives
  union all select 'health_scores=' || count(*) from health_scores
  union all select 'admin_audit_log=' || count(*) from admin_audit_log;
")"
echo "$counts"

psql "$admin_url" -v ON_ERROR_STOP=1 -c "DROP DATABASE \"$DRILL_DATABASE\""
created=0
echo "restore drill OK"
