#!/usr/bin/env bash
# ============================================================================
# Smart deploy for NarrativeHealth (idempotent — only does what changed).
#
#   git up        → 1. pull code (skip everything when already up to date)
#   2. install deps only when package.json / lockfile changed
#      (+ python deps only when backend/requirements*.txt changed)
#   3. always run raw-SQL migrations (idempotent; skips files recorded in
#      _raw_migrations) — a file hash is not proof the SQL reached the DB
#   4. rebuild Next when code or source/config/deps/migrations changed
#   5. pm2 restart — nextjs-dashboard after a build; fastapi-backend after
#      backend python changes; both after a full pull, after .env changes, or
#      when the running process started before the current build/commit
#      (a process keeps the code and env it was started with)
#
# Usage:
#   bash scripts/deploy.sh             # full smart run (có CI gate)
#   bash scripts/deploy.sh --force     # ignore markers, do everything (KHÔNG bypass CI gate)
#   bash scripts/deploy.sh --force-ci  # bỏ qua CI gate cho SHA mới nhất của origin/main;
#                                      # bắt buộc NH_DEPLOY_FORCE_REASON (>=10 ký tự)
#                                      # và NH_DEPLOY_FORCE_BY; ghi audit log
#
# NH-02 (docs/NH-02_DEPLOYMENT_GOVERNANCE_AUDIT.md):
#   0. Git preconditions: branch main, tree sạch, không merge/rebase dở,
#      không commit chưa push, HEAD là tổ tiên của origin/main
#   1. TARGET = SHA mới nhất của origin/main → CI gate cho đúng SHA đó
#      (workflow "CI", completed/success, đủ 6 job) → fast-forward đúng TARGET
#   2. deps → migrate (fail: dừng) → build (fail: dừng) → pm2 restart (fail: dừng)
#   3. smoke test sau restart (+ probe FastAPI nếu FastAPI restart) — fail: dừng
#   Không tự rollback code/DB. Marker chỉ ghi khi mọi bước thành công.
# ============================================================================
set -uo pipefail
# cron / ssh không tương tác không nạp PATH của shell đăng nhập → thêm node/npm/pm2.
for _node_bin in \
  "$HOME/.local/share/fnm/aliases/default/bin" \
  "$HOME/.nvm/current/bin" \
  "$HOME/.local/bin" \
  "/usr/local/bin" \
  "/usr/bin"; do
  [[ -d "$_node_bin" ]] && PATH="$_node_bin:$PATH"
done
export PATH
cd "$(dirname "$0")/.."
ORIG_ARGS=("$@")

STATE_DIR=".deploy-state"
mkdir -p "$STATE_DIR"
MARK="$STATE_DIR/last-deploy.env"

# pm2 process names (must match `pm2 list` on the server)
PM2_NEXT="nextjs-dashboard"
PM2_PY="fastapi-backend"

log()  { printf '\033[1;36m[deploy]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[  ok  ]\033[0m %s\n' "$*"; }
skip() { printf '\033[2m[ skip ]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[ warn ]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[ FAIL ]\033[0m %s\n' "$*" >&2; exit 1; }

FORCE=0
FORCE_CI=0
for _arg in "$@"; do
  case "$_arg" in
    --force) FORCE=1 ;;
    --force-ci) FORCE_CI=1 ;;
    *) die "tham số không hợp lệ: $_arg (chỉ hỗ trợ --force, --force-ci)" ;;
  esac
done

pm2_restart() {
  local name="$1"
  if ! command -v pm2 >/dev/null 2>&1; then
    warn "pm2 not installed — start/reload manually"
    return 1
  fi
  if pm2 describe "$name" >/dev/null 2>&1; then
    if pm2 restart "$name" --update-env >/dev/null; then
      ok "pm2: $name restarted"
      return 0
    fi
    warn "pm2 restart $name failed"
    return 1
  fi
  warn "pm2 process '$name' not found — check 'pm2 list'"
  return 1
}

# Epoch second when a pm2 app started (0 = not running / pm2 unavailable).
pm2_started_at() {
  local name="$1" ms=""
  command -v pm2 >/dev/null 2>&1 || { echo 0; return; }
  ms=$(pm2 jlist 2>/dev/null | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  try {
    const apps = JSON.parse(s);
    const app = apps.find((a) => a.name === process.argv[1]);
    const up = app && app.pm2_env && app.pm2_env.pm_uptime;
    if (up) process.stdout.write(String(up));
  } catch {}
});' "$name" 2>/dev/null)
  if [[ "$ms" =~ ^[0-9]+$ ]]; then echo $(( ms / 1000 )); else echo 0; fi
}

# ─── Load previous state ────────────────────────────────────────────────────
PREV_LOCK=""; PREV_SRC=""; PREV_PY=""; PREV_PY_HASH=""; PREV_ENV=""; PREV_COMMIT=""
# STALE-GUARD: a build whose pm2 restart failed (or was skipped because pm2
# was momentarily unavailable) must NOT be forgotten — retry the restart on
# the very next run, even when nothing else changed.
PENDING_NEXT_RESTART=0
PENDING_PY_RESTART=0
if [[ -f "$STATE_DIR/pending-restarts" ]]; then
  source "$STATE_DIR/pending-restarts"
fi
if [[ -f "$MARK" && $FORCE -eq 0 ]]; then
  # shellcheck disable=SC1090
  source "$MARK"
fi

STARTED=$(date +%s)
SCRIPT_HASH_BEFORE=$(sha256sum "$0" 2>/dev/null | cut -d' ' -f1)
EXPECTED_BRANCH="main"
log "Smart deploy — branch yêu cầu: $EXPECTED_BRANCH"

# ─── 0. Git preconditions (NH-02) — fail-closed, KHÔNG tự restore file ──────
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
[[ "$CURRENT_BRANCH" == "$EXPECTED_BRANCH" ]] \
  || die "đang ở branch '$CURRENT_BRANCH', chỉ deploy từ '$EXPECTED_BRANCH'"

GIT_DIR_PATH="$(git rev-parse --git-dir 2>/dev/null || echo .git)"
for _marker in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD BISECT_LOG rebase-merge rebase-apply; do
  if [[ -e "$GIT_DIR_PATH/$_marker" ]]; then
    die "git đang dở thao tác ($_marker) — xử lý xong rồi deploy lại"
  fi
done

DIRTY="$(git status --porcelain 2>/dev/null)" \
  || die "git status thất bại — không xác minh được working tree; dừng deploy"
if [[ -n "$DIRTY" ]]; then
  printf '%s\n' "$DIRTY" >&2
  die "working tree không sạch — commit/stash/cất file trước khi deploy (script không tự restore file nào, kể cả next-env.d.ts)"
fi

git fetch origin "$EXPECTED_BRANCH" --quiet || die "git fetch origin $EXPECTED_BRANCH thất bại"
TARGET="$(git rev-parse "origin/$EXPECTED_BRANCH" 2>/dev/null || true)"
[[ "$TARGET" =~ ^[0-9a-f]{40}$ ]] || die "không lấy được SHA của origin/$EXPECTED_BRANCH"

UNPUSHED="$(git rev-list --count "origin/$EXPECTED_BRANCH..HEAD")" \
  || die "git rev-list thất bại — không xác minh được commit chưa push; dừng deploy"
[[ "$UNPUSHED" =~ ^[0-9]+$ ]] \
  || die "git rev-list trả kết quả không hợp lệ ('$UNPUSHED') — dừng deploy"
[[ "$UNPUSHED" == "0" ]] \
  || die "có $UNPUSHED commit local chưa push lên origin/$EXPECTED_BRANCH — push hoặc bỏ trước khi deploy"
if ! git merge-base --is-ancestor HEAD "$TARGET"; then
  die "HEAD không phải tổ tiên của origin/$EXPECTED_BRANCH (lịch sử phân nhánh) — không fast-forward được"
fi
ok "git preconditions OK (target: ${TARGET:0:7})"

NEED_BUILD=0; NEED_DEPS=0; NEED_MIG=0; PULLED=0; PY_CHANGED=0

# ─── 1. CI gate cho đúng TARGET → fast-forward đúng TARGET ──────────────────
# Không có tham số chọn SHA khác: TARGET luôn là origin/main mới nhất vừa fetch.
# Gate LUÔN chạy cho TARGET, kể cả sau self-reexec. Không có biến môi trường nào
# được coi là bằng chứng "đã kiểm tra CI" (caller tự đặt được → bypass).
GATE_SNAPSHOT="$STATE_DIR/ci-gate-last.json"
rm -f "$GATE_SNAPSHOT"
log "kiểm tra CI cho ${TARGET:0:7}…"
GATE_RC=0
npx tsx scripts/deploy/ci-gate.ts --sha "$TARGET" --capture "$GATE_SNAPSHOT" || GATE_RC=$?
# Exit contract của ci-gate.ts: 0 = cho phép, 1 = CI chưa xanh/API lỗi
# (đã có snapshot allow=false) → có thể --force-ci, 2 = lỗi kỹ thuật
# (tham số sai / không ghi được snapshot bắt buộc) → KHÔNG bao giờ bypass.
if [[ $GATE_RC -eq 0 ]]; then
  CI_GATE_OK=1
elif [[ $GATE_RC -eq 1 ]]; then
  CI_GATE_OK=0
else
  die "CI gate lỗi kỹ thuật (exit $GATE_RC): không xác minh được CI hoặc không ghi được snapshot — dừng deploy, --force-ci KHÔNG bỏ qua được lỗi này"
fi
if [[ $CI_GATE_OK -ne 1 ]]; then
  if [[ $FORCE_CI -ne 1 ]]; then
    die "CI gate CHẶN deploy ${TARGET:0:7} (xem log [ci-gate] ở trên). Nếu thật sự cần bỏ qua: --force-ci kèm NH_DEPLOY_FORCE_REASON và NH_DEPLOY_FORCE_BY"
  fi
  FORCE_REASON="$(printf '%s' "${NH_DEPLOY_FORCE_REASON:-}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  FORCE_BY="$(printf '%s' "${NH_DEPLOY_FORCE_BY:-}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  if [[ ${#FORCE_REASON} -lt 10 || -z "$FORCE_BY" ]]; then
    die "--force-ci cần NH_DEPLOY_FORCE_REASON (>= 10 ký tự) và NH_DEPLOY_FORCE_BY — CI gate vẫn chặn ${TARGET:0:7}"
  fi
  DEPLOY_OS_USER="$(id -un 2>/dev/null || echo unknown)"
  SSH_CLIENT_INFO="${SSH_CLIENT:-}${SSH_CONNECTION:+ | $SSH_CONNECTION}"
  # Kiểm snapshot TRƯỚC khi ghi audit log: phải tồn tại, parse được, đúng SHA,
  # allow=false và có reason. Không đạt → die, không deploy.
  # Giá trị truyền qua argv (không qua process.env) để không phát sinh env key giả.
  node -e '
      const fs = require("node:fs");
      const [logFile, target, branch, snapshotFile, osUser, sshClient, approver, reason] = process.argv.slice(1);
      let ciState;
      try { ciState = JSON.parse(fs.readFileSync(snapshotFile, "utf8")); }
      catch (e) { console.error("[deploy] --force-ci: không đọc được snapshot CI: " + e.message); process.exit(1); }
      if (!ciState || typeof ciState !== "object"
          || String(ciState.sha || "").toLowerCase() !== target.toLowerCase()
          || ciState.allow !== false
          || typeof ciState.reason !== "string" || ciState.reason.trim() === "") {
        console.error("[deploy] --force-ci: snapshot CI không hợp lệ (cần sha==TARGET, allow=false, reason) — dừng deploy");
        process.exit(1);
      }
      const record = {
        ts: new Date().toISOString(),
        target_sha: target,
        branch: branch,
        ci_state: ciState,
        os_user: osUser,
        ssh_client: sshClient || null,
        declared_approver: approver,
        reason: reason,
      };
      fs.appendFileSync(logFile, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
    ' "$STATE_DIR/force-overrides.log" "$TARGET" "$EXPECTED_BRANCH" "$GATE_SNAPSHOT" \
    "$DEPLOY_OS_USER" "$SSH_CLIENT_INFO" "$FORCE_BY" "$FORCE_REASON" \
    || die "--force-ci không hợp lệ (snapshot thiếu/sai SHA/không đọc được) hoặc không ghi được audit log — dừng deploy"
  warn "CI gate BỎ QUA bằng --force-ci: target=${TARGET:0:7} người khai báo='$FORCE_BY' (đã ghi $STATE_DIR/force-overrides.log)"
fi

if [[ "$(git rev-parse HEAD)" != "$TARGET" ]]; then
  log "fast-forward tới ${TARGET:0:7}…"
  git merge --ff-only "$TARGET" || die "fast-forward tới $TARGET thất bại"
  PULLED=1
  ok "code updated: $(git rev-parse --short HEAD)"
else
  skip "code already up to date ($(git rev-parse --short HEAD))"
fi
[[ "$(git rev-parse HEAD)" == "$TARGET" ]] \
  || die "HEAD sau fast-forward không khớp TARGET $TARGET"

# SELF-REEXEC: fast-forward can replace this script while bash is still running
# the old copy. If the script changed, re-run the new copy from the start; the
# new copy runs the CI gate again for TARGET (never trust an env flag).
SCRIPT_HASH_AFTER=$(sha256sum "$0" 2>/dev/null | cut -d' ' -f1)
if [[ $PULLED -eq 1 && "$SCRIPT_HASH_AFTER" != "$SCRIPT_HASH_BEFORE" ]]; then
  if [[ "${DEPLOY_REEXEC:-0}" != "1" ]]; then
    log "deploy script changed after pull — re-running the new version"
    exec env DEPLOY_REEXEC=1 bash "$0" "${ORIG_ARGS[@]}"
  fi
  die "deploy script thay đổi lần nữa sau lần re-exec đầu tiên — dừng deploy để không chạy script cũ trên cây code mới; chạy lại deploy thủ công"
fi

# CODE-CHANGED: the marker only proves what the LAST successful deploy saw. A
# commit can arrive outside the script (`git pull` by hand) or a run can stop
# after the pull, so a HEAD that differs from the marker also counts as new
# code. Without this, migration/restart were skipped after a manual pull.
HEAD_SHORT=$(git rev-parse --short HEAD 2>/dev/null || echo "")
CODE_CHANGED=0
if [[ $PULLED -eq 1 ]]; then
  CODE_CHANGED=1
elif [[ -n "$PREV_COMMIT" && -n "$HEAD_SHORT" && "$HEAD_SHORT" != "$PREV_COMMIT" ]]; then
  CODE_CHANGED=1
  warn "HEAD $HEAD_SHORT differs from last deploy ($PREV_COMMIT) — treating it as new code"
fi

# ─── 2a. Node dependencies: install only when lockfile inputs changed ───────
LOCK_HASH=$(cat package.json package-lock.json bun.lock 2>/dev/null | sha256sum | cut -d' ' -f1)
if [[ $FORCE -eq 1 || "$LOCK_HASH" != "$PREV_LOCK" ]]; then
  log "installing node dependencies…"
  if command -v bun >/dev/null 2>&1 && [[ -f bun.lock ]]; then
    bun install --frozen-lockfile || npm install
  else
    npm install
  fi
  NEED_DEPS=1
  ok "node dependencies ready"
else
  skip "node dependencies unchanged"
fi

# ─── 2b. Python dependencies: install only when backend requirements changed
REQ_HASH=$(cat backend/requirements*.txt 2>/dev/null | sha256sum | cut -d' ' -f1)
if [[ $FORCE -eq 1 || "$REQ_HASH" != "$PREV_PY" ]]; then
  if [[ -n "$(ls backend/requirements*.txt 2>/dev/null)" ]]; then
    log "installing python dependencies…"
    PIP=""
    for candidate in .venv/bin/pip venv/bin/pip; do
      [[ -x "$candidate" ]] && { PIP="$candidate"; break; }
    done
    if [[ -n "$PIP" ]]; then
      "$PIP" install -q -r backend/requirements.txt && ok "python deps (venv)"
    elif command -v pip3 >/dev/null 2>&1; then
      pip3 install -q --user -r backend/requirements.txt && ok "python deps (--user)"
    else
      warn "pip not found — skipped python deps"
    fi
  fi
fi

# ─── 3. Migrations: always run the idempotent runner ────────────────────────
# scripts/migrate-raw.ts applies every drizzle/migrations/*.sql through the pg
# driver (no psql needed), records sha256 per file in _raw_migrations, and is
# idempotent end-to-end. It replaces `drizzle-kit migrate`, which requires the
# meta/_journal.json state this repo's DB never had (schema was built via
# db:push), and fails without psql on bare VPSes.
# The marker hash is NOT proof the SQL ran: 0048 was skipped because the marker
# already held the hash from a run that pulled the files but stopped before the
# migration step. Run the runner every deploy — it compares each file against
# `_raw_migrations` and skips what is already applied, so a repeat is cheap.
log "applying migrations (raw SQL runner, idempotent)…"
if npx tsx scripts/migrate-raw.ts || bun scripts/migrate-raw.ts; then
  ok "migrations applied"
  NEED_MIG=1
else
  die "migration runner FAILED — dừng trước khi build/restart. KHÔNG tự rollback DB. Code hiện tại: $(git rev-parse --short HEAD). Kiểm tra _raw_migrations và file SQL lỗi rồi chạy lại deploy."
fi

# ─── 4. Build: only when source / config / deps / migrations changed ───────
SRC_HASH=$( (git rev-parse HEAD; find src next.config.ts drizzle.config.ts tsconfig.json package.json -type f 2>/dev/null | sort | xargs sha256sum 2>/dev/null) | sha256sum | cut -d' ' -f1 )
if [[ $FORCE -eq 1 || $CODE_CHANGED -eq 1 || "$SRC_HASH" != "$PREV_SRC" ]]; then
  # BUILD-SWAP: build vào thư mục tạm, không ghi đè .next mà process cũ đang
  # phục vụ. Chỉ đổi thư mục sau khi build thành công; nếu build lỗi thì giữ
  # nguyên bản cũ và thoát.
  BUILD_DIR=".next-build"
  PREV_DIR=".next-prev"
  log "building Next.js into $BUILD_DIR (cpus capped — safe on small VPS)…"
  rm -rf "$BUILD_DIR"
  if ! NEXT_DIST_DIR="$BUILD_DIR" npm run build; then
    warn "build FAILED — keeping previous .next"
    rm -rf "$BUILD_DIR"
    exit 1
  fi
  if [[ ! -f "$BUILD_DIR/BUILD_ID" ]]; then
    warn "build output missing $BUILD_DIR/BUILD_ID — keeping previous .next"
    rm -rf "$BUILD_DIR"
    exit 1
  fi
  rm -rf "$PREV_DIR"
  if [[ -d .next ]]; then mv .next "$PREV_DIR"; fi
  if ! mv "$BUILD_DIR" .next; then
    warn "build swap FAILED — restoring previous .next"
    if [[ -d "$PREV_DIR" && ! -d .next ]]; then mv "$PREV_DIR" .next; fi
    exit 1
  fi
  ok "build completed"
  NEED_BUILD=1
else
  skip "build unchanged — reusing existing .next"
fi

# ─── 5. pm2 restarts — when code, env or process age says they are stale ────
# backend python sources changed? (backend/ excluding caches/logs)
PY_HASH=$(find backend -name '*.py' -not -path '*__pycache__*' 2>/dev/null | sort | xargs sha256sum 2>/dev/null | sha256sum | cut -d' ' -f1)
if [[ $FORCE -eq 1 || "$PY_HASH" != "$PREV_PY_HASH" ]]; then
  PY_CHANGED=1
fi

# STALE-PROC: a pm2 process keeps the code and env it was started with. The
# last-deploy marker only proves a restart was *attempted*, so also compare the
# process start time with .env, the .next build and the newest backend source.
ENV_HASH=$(cat .env .env.local .env.production 2>/dev/null | sha256sum | cut -d' ' -f1)
ENV_CHANGED=0
if [[ -n "$PREV_ENV" && "$ENV_HASH" != "$PREV_ENV" ]]; then
  ENV_CHANGED=1
fi

BUILD_TS=$(stat -c %Y .next/BUILD_ID 2>/dev/null || echo 0)
HEAD_TS=$(git log -1 --format=%ct 2>/dev/null || echo 0)
PY_NEWEST_TS=$(find backend -name '*.py' -not -path '*__pycache__*' -printf '%T@\n' 2>/dev/null | sort -n | tail -1 | cut -d. -f1)
PY_NEWEST_TS=${PY_NEWEST_TS:-0}
NEXT_START_TS=$(pm2_started_at "$PM2_NEXT")
PY_START_TS=$(pm2_started_at "$PM2_PY")

NEXT_REASON=""; PY_REASON=""
if [[ $CODE_CHANGED -eq 1 ]]; then NEXT_REASON="new code"; fi
if [[ $NEED_BUILD -eq 1 ]]; then NEXT_REASON="${NEXT_REASON:+$NEXT_REASON, }new build"; fi
if [[ $ENV_CHANGED -eq 1 ]]; then NEXT_REASON="${NEXT_REASON:+$NEXT_REASON, }.env changed"; fi
if [[ $NEXT_START_TS -gt 0 ]]; then
  if [[ $NEXT_START_TS -lt $BUILD_TS ]]; then NEXT_REASON="${NEXT_REASON:+$NEXT_REASON, }process older than .next build"; fi
  if [[ $NEXT_START_TS -lt $HEAD_TS ]]; then NEXT_REASON="${NEXT_REASON:+$NEXT_REASON, }process older than HEAD commit"; fi
fi

if [[ $CODE_CHANGED -eq 1 ]]; then PY_REASON="new code"; fi
if [[ $PY_CHANGED -eq 1 ]]; then PY_REASON="${PY_REASON:+$PY_REASON, }python changed"; fi
if [[ $ENV_CHANGED -eq 1 ]]; then PY_REASON="${PY_REASON:+$PY_REASON, }.env changed"; fi
if [[ $PY_START_TS -gt 0 ]]; then
  if [[ $PY_START_TS -lt $PY_NEWEST_TS ]]; then PY_REASON="${PY_REASON:+$PY_REASON, }process older than backend sources"; fi
  if [[ $PY_START_TS -lt $HEAD_TS ]]; then PY_REASON="${PY_REASON:+$PY_REASON, }process older than HEAD commit"; fi
fi

NEXT_RESTART_OK=1; PY_RESTART_OK=1
NEXT_RESTARTED=0; PY_RESTARTED=0
if [[ -n "$NEXT_REASON" || $PENDING_NEXT_RESTART -eq 1 ]]; then
  [[ $PENDING_NEXT_RESTART -eq 1 && -z "$NEXT_REASON" ]] && warn "retrying pending nextjs-dashboard restart from a previous run"
  [[ -n "$NEXT_REASON" ]] && log "restarting nextjs-dashboard ($NEXT_REASON)"
  if pm2_restart "$PM2_NEXT"; then NEXT_RESTARTED=1; else NEXT_RESTART_OK=0; fi
else
  skip "nextjs-dashboard restart not needed (build, env and process age all current)"
fi

if [[ -n "$PY_REASON" || $PENDING_PY_RESTART -eq 1 ]]; then
  [[ $PENDING_PY_RESTART -eq 1 && -z "$PY_REASON" ]] && warn "retrying pending fastapi-backend restart from a previous run"
  [[ -n "$PY_REASON" ]] && log "restarting fastapi-backend ($PY_REASON)"
  if pm2_restart "$PM2_PY"; then PY_RESTARTED=1; else PY_RESTART_OK=0; fi
else
  skip "fastapi-backend restart not needed (python, env and process age all current)"
fi

# Persist pending-restart flags when a required restart did not succeed.
if [[ $NEXT_RESTART_OK -eq 1 && $PY_RESTART_OK -eq 1 ]]; then
  rm -f "$STATE_DIR/pending-restarts"
else
  cat > "$STATE_DIR/pending-restarts" <<EOF
PENDING_NEXT_RESTART=$(( 1 - NEXT_RESTART_OK ))
PENDING_PY_RESTART=$(( 1 - PY_RESTART_OK ))
EOF
  NEXT_STATE="ok"; [[ $NEXT_RESTART_OK -eq 1 ]] || NEXT_STATE="FAILED"
  PY_STATE="ok";   [[ $PY_RESTART_OK -eq 1 ]]   || PY_STATE="FAILED"
  NEXT_STARTED_FLAG="no"; [[ $NEXT_RESTARTED -eq 1 ]] && NEXT_STARTED_FLAG="yes"
  PY_STARTED_FLAG="no";   [[ $PY_RESTARTED -eq 1 ]]   && PY_STARTED_FLAG="yes"
  die "pm2 restart thất bại — nextjs-dashboard: restart=$NEXT_STARTED_FLAG (status=$NEXT_STATE), fastapi-backend: restart=$PY_STARTED_FLAG (status=$PY_STATE); pending=$STATE_DIR/pending-restarts (PENDING_NEXT_RESTART=$(( 1 - NEXT_RESTART_OK )), PENDING_PY_RESTART=$(( 1 - PY_RESTART_OK ))). Deploy KHÔNG thành công; các service có thể đang chạy hai phiên bản khác nhau; KHÔNG tự rollback — xem OPS_RUNBOOK mục 1.3"
fi

# ─── 5b. Smoke + FastAPI probe (chỉ khi có restart pm2, hoặc --force) ───────
if [[ $FORCE -eq 1 || $NEXT_RESTARTED -eq 1 || $PY_RESTARTED -eq 1 ]]; then
  SMOKE_LOG="$STATE_DIR/last-smoke.log"
  SMOKE_TIMEOUT="${SMOKE_TIMEOUT_SECONDS:-30}"
  log "chạy smoke test sau deploy (timeout ${SMOKE_TIMEOUT}s)…"
  SMOKE_RC=0
  timeout "$SMOKE_TIMEOUT" bash scripts/deploy/smoke-admin.sh 2>&1 | tee "$SMOKE_LOG" || SMOKE_RC=$?
  if [[ $SMOKE_RC -eq 124 ]]; then
    die "smoke test TIMEOUT sau ${SMOKE_TIMEOUT}s — deploy KHÔNG thành công, không tự rollback. Xem $SMOKE_LOG"
  elif [[ $SMOKE_RC -ne 0 ]]; then
    die "smoke test FAIL (exit $SMOKE_RC) — deploy KHÔNG thành công, không tự rollback. Xem $SMOKE_LOG"
  fi
  ok "smoke test OK"
else
  skip "không có restart pm2 — bỏ qua smoke test"
fi

if [[ $PY_RESTARTED -eq 1 ]]; then
  # Probe trực tiếp FastAPI trên loopback (port 8000), không qua Next/Nginx.
  # FastAPI trả {"status":"ok","service":"narrative-health-dashboard"}; Next /api/health trả { ok }.
  FASTAPI_HEALTH_URL="${FASTAPI_HEALTH_URL:-http://127.0.0.1:8000/api/health}"
  FASTAPI_PROBE_LOG="$STATE_DIR/last-fastapi-probe.log"
  # FastAPI vừa được pm2 restart có thể mất vài giây mới mở port 8000 → thử lại
  # tối đa FASTAPI_PROBE_ATTEMPTS lần, cách nhau 1s (mặc định 15).
  PROBE_ATTEMPTS="${FASTAPI_PROBE_ATTEMPTS:-15}"
  [[ "$PROBE_ATTEMPTS" =~ ^[0-9]+$ && "$PROBE_ATTEMPTS" -ge 1 ]] || PROBE_ATTEMPTS=15
  log "probe FastAPI trực tiếp: $FASTAPI_HEALTH_URL (tối đa ${PROBE_ATTEMPTS} lần) …"
  PROBE_RC=1
  PROBE_BODY=""
  for ((_try=1; _try<=PROBE_ATTEMPTS; _try++)); do
    PROBE_RC=0
    PROBE_BODY="$(curl --max-time 5 -fsS "$FASTAPI_HEALTH_URL" 2>>"$FASTAPI_PROBE_LOG")" || PROBE_RC=$?
    printf '%s fastapi_probe url=%s try=%s/%s exit=%s body=%s\n' "$(date -Iseconds)" "$FASTAPI_HEALTH_URL" "$_try" "$PROBE_ATTEMPTS" "$PROBE_RC" "$(printf '%s' "$PROBE_BODY" | tr '\n' ' ' | cut -c1-300)" >> "$FASTAPI_PROBE_LOG"
    if [[ $PROBE_RC -eq 0 ]] && printf '%s' "$PROBE_BODY" | node -e '
        let s = "";
        process.stdin.on("data", (d) => (s += d)).on("end", () => {
          try {
            const j = JSON.parse(s);
            process.exit(j && j.status === "ok" && j.service === "narrative-health-dashboard" ? 0 : 1);
          } catch { process.exit(1); }
        });'; then
      break
    fi
    [[ $_try -lt $PROBE_ATTEMPTS ]] && sleep 1
  done
  if [[ $PROBE_RC -ne 0 ]]; then
    die "FastAPI probe FAIL (exit $PROBE_RC) tại $FASTAPI_HEALTH_URL sau $PROBE_ATTEMPTS lần thử — deploy KHÔNG thành công, không tự rollback. Xem $FASTAPI_PROBE_LOG"
  fi
  if ! printf '%s' "$PROBE_BODY" | node -e '
      let s = "";
      process.stdin.on("data", (d) => (s += d)).on("end", () => {
        try {
          const j = JSON.parse(s);
          process.exit(j && j.status === "ok" && j.service === "narrative-health-dashboard" ? 0 : 1);
        } catch { process.exit(1); }
      });'; then
    die "FastAPI probe nhận body không đúng FastAPI tại $FASTAPI_HEALTH_URL sau $PROBE_ATTEMPTS lần thử (cần status=ok, service=narrative-health-dashboard — kiểm tra URL có đi nhầm Next/Nginx không) — deploy KHÔNG thành công"
  fi
  ok "FastAPI probe OK"
fi

# ─── Persist state ──────────────────────────────────────────────────────────
cat > "$MARK" <<EOF
PREV_COMMIT=$(git rev-parse --short HEAD)
PREV_LOCK=$LOCK_HASH
PREV_SRC=$SRC_HASH
PREV_PY_HASH=$PY_HASH
PREV_ENV=$ENV_HASH
LAST_RUN=$(date -Iseconds)
EOF

DUR=$(( $(date +%s) - STARTED ))
log "done in ${DUR}s — (code:$PULLED deps:$NEED_DEPS mig:$NEED_MIG build:$NEED_BUILD pyChanged:$PY_CHANGED envChanged:$ENV_CHANGED)"
