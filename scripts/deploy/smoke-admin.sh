#!/usr/bin/env bash
# Smoke test sau deploy — chạy trên VPS, không cần Playwright.
#
#   SMOKE_BASE_URL=http://127.0.0.1:3000 ./scripts/deploy/smoke-admin.sh
#
# Kiểm tra đúng thứ đã từng hỏng: app sống, trang login render, và một POST
# same-origin tới /api/auth/login KHÔNG bị middleware CSRF chặn (403). Sai mật
# khẩu trả 400/401 là bình thường; 403 "Cross-site request bị từ chối." là lỗi.
set -euo pipefail

BASE_URL="${SMOKE_BASE_URL:-http://127.0.0.1:3000}"
fail=0

pass() { printf 'PASS  %s\n' "$1"; }
bad()  { printf 'FAIL  %s\n' "$1"; fail=1; }

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/api/health" || true)
if [ "$code" = "200" ]; then pass "GET /api/health -> 200"; else bad "GET /api/health -> $code"; fi

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/admin/login" || true)
if [ "$code" = "200" ]; then pass "GET /admin/login -> 200"; else bad "GET /admin/login -> $code"; fi

# POST same-origin giả lập trình duyệt; body rỗng có mật khẩu sai.
resp=$(curl -s -w '\n%{http_code}' -X POST "$BASE_URL/api/auth/login" \
  -H 'content-type: application/json' \
  -H "origin: $BASE_URL" \
  -H 'sec-fetch-site: same-origin' \
  --data '{"username":"smoke-test-user","password":"not-a-real-password"}' || true)
code=$(printf '%s' "$resp" | tail -n1)
body=$(printf '%s' "$resp" | sed '$d')

if [ "$code" = "403" ]; then
  bad "POST /api/auth/login bị CSRF chặn (403): $body"
elif [ "$code" = "000" ]; then
  bad "POST /api/auth/login không kết nối được"
else
  pass "POST /api/auth/login không bị CSRF chặn -> $code"
fi

if [ "$fail" -ne 0 ]; then
  echo
  echo "Smoke FAIL — xem 'pm2 logs' để biết chi tiết (log JSON có event=csrf.blocked)."
  exit 1
fi

echo
echo "Smoke OK."
