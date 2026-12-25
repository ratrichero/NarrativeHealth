# NH-02 — Deployment Governance Audit & Design

- Ngày: 2026-12-24
- Trạng thái:
  - Design approved (2026-12-24)
  - Implementation complete — 5 file: `scripts/deploy.sh`, `scripts/deploy/ci-gate.ts`,
    `scripts/__tests__/ci-gate.test.ts`, `docs/OPS_RUNBOOK.md`, tài liệu này
  - Independent review complete (4 vòng) — APPROVED: STAGING ONLY
  - Architect quyết định **bỏ staging**, cho phép deploy thẳng production (2026-12-25)
  - Production deploy: **thành công** — commit `eb24755`, CI run `51717958621` (6/6), VPS đã xác minh
  - NH-02: chờ Architect xác nhận đóng
- Vai trò: GPT = Planner/Architect · Coding Agent = DeepSeek
- Phạm vi: quy trình deploy từ SSH lên VPS và CI deployment gate

Mục tiêu: không để một commit có CI không đạt điều kiện được deploy lên VPS.
Nguyên tắc: **gate bảo vệ đúng commit SHA sẽ deploy, không chỉ bảo vệ branch**.
Nếu không chứng minh được commit an toàn, mặc định dừng (fail-closed).

---

## 1. Current-state flow

Deploy chạy **trên VPS** (SSH), trong `/home/ubuntu/narrative-health-dashboard`,
bằng `bash scripts/deploy.sh` (hoặc alias `git up`).

| Bước | Việc hiện tại | Ghi chú |
| --- | --- | --- |
| 0 | `BRANCH=$(git rev-parse --abbrev-ref HEAD)` | Không kiểm tra phải `main` |
| 1 | `git fetch origin $BRANCH` → `git pull --ff-only origin $BRANCH` | Pull fail chỉ cảnh báo, chạy tiếp code cũ |
| 2 | `npm install` nếu hash `package.json`/lockfile đổi; pip nếu backend requirements đổi | |
| 3 | `npx tsx scripts/migrate-raw.ts` mỗi lần | Fail chỉ cảnh báo, chạy tiếp |
| 4 | `npm run build` vào `.next-build`, kiểm `BUILD_ID`, đổi `.next` → `.next-prev`, đưa build mới vào `.next` | Build fail: giữ `.next` cũ, exit 1 |
| 5 | `pm2 restart` có điều kiện (code/env/tuổi process) | Fail: ghi `pending-restarts`, vẫn exit 0 |
| 6 | Ghi `.deploy-state/last-deploy.env` | Luôn ghi, kể cả khi bước 3/5 lỗi |

Thông tin nguồn code:
- Branch: checkout hiện tại trên VPS (thường là `main`).
- Commit: `HEAD` sau pull. Không có bước kiểm tra CI.
- Không có script nào trong repo gọi GitHub API.

Kiểm tra sau deploy hiện tại:
- `scripts/deploy/smoke-admin.sh` — thủ công, không nằm trong `deploy.sh`.
- `scripts/ops-watchdog.ts` — cron 5 phút, gọi `/api/health` của Next (3000) và FastAPI (8000), cảnh báo Telegram.
- `GET /api/health` (Next): public chỉ trả `{ ok }` (DB sống); chi tiết cần `x-scheduler-token`.
- `GET /api/health` (FastAPI): public, trả `{"status":"ok"}`.

Rollback hiện tại:
- Code: chỉ thủ công; `.next-prev` giữ bản build trước; không có script rollback.
- DB: `scripts/deploy/backup-db.sh` chạy cron 2h sáng, giữ 7 ngày, **chỉ trên VPS** (chưa có rclone/bucket).
- `scripts/deploy/restore-drill.sh` kiểm backup vào DB tạm (không đụng production).
- Docs ghi rõ: **không rollback code sau khi migration 0041/0048 đã xóa cột**.

`--force` hiện tại: bỏ qua marker để làm lại mọi bước build/install. Không liên quan bypass CI.

---

## 2. Rủi ro hiện tại

| # | Rủi ro | Mức |
| --- | --- | --- |
| 1 | Không có CI gate — commit đỏ CI vẫn deploy được | Cao |
| 2 | Race condition nếu kiểm tra "main mới nhất" rồi mới pull | Cao |
| 3 | Migration fail vẫn build và restart code mới trên schema cũ | Cao |
| 4 | pm2 restart fail vẫn exit 0, `.next` đã bị đổi | Cao |
| 5 | Pull fail vẫn exit 0, dễ tưởng đã deploy bản mới | Trung bình |
| 6 | Không kiểm tra branch, working tree, commit local, merge/rebase dang dở | Trung bình |
| 7 | Health/smoke sau deploy là thủ công; watchdog chỉ phát hiện sau (5 phút) | Trung bình |
| 8 | Rollback code thủ công, chưa có quy trình xác nhận tương thích schema | Trung bình |
| 9 | GitHub API (public, chưa token) giới hạn 60 request/giờ/IP; API lỗi/timeout/hết quota | Trung bình |

---

## 3. Thiết kế đã chốt

### A. Kiểm tra branch và trạng thái Git trước khi deploy

`deploy.sh` chỉ chạy trên `main`. Mọi điều kiện dưới đây phải đạt; sai → dừng (exit khác 0) trước khi đụng tới build/migration/pm2.

1. Branch hiện tại đúng `main` (`git rev-parse --abbrev-ref HEAD` = `main`).
2. Không có merge/rebase/cherry-pick/bisect dang dở: không tồn tại
   `MERGE_HEAD`, `REBASE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `BISECT_LOG` trong git dir.
3. Working tree sạch (`git status --porcelain` rỗng). Nếu chính `git status` thất bại
   → dừng deploy (không coi output rỗng là sạch).
   - Mọi file đang sửa/đã stage/untracked đều chặn deploy.
   - Deploy script **không tự chạy `git checkout`/restore bất kỳ file nào**.
   - `next-env.d.ts`: đã kiểm tra — file khớp `.gitignore` (`*next-env*`), không được track,
     nên không xuất hiện trong `git status` và không cần ngoại lệ.
     Nếu sau này file được track và bị sửa: deploy **dừng**. Chỉ được khôi phục khi đã
     xác nhận diff chỉ nằm trong file generated này (có header
     `// NOTE: This file should not be edited`). Diff khác → dừng và yêu cầu xử lý
     working tree thủ công. Bản triển khai NH-02 không tự động restore.
   - File bị ignore khác (`.env`, `.deploy-state/`, `.next*`) không tính.
4. `git fetch origin main`; không có commit local chưa push: `git rev-list --count origin/main..HEAD` phải bằng 0.
5. `HEAD` phải là tổ tiên của `TARGET` (`git merge-base --is-ancestor HEAD TARGET`), để chỉ fast-forward, không ghi đè thay đổi local.
6. Nếu đang ở đúng `TARGET` → không có code mới (vẫn đi tiếp các bước phụ thuộc marker như hiện nay).

### B. Pin SHA và kiểm tra CI đúng SHA

Trình tự (sau khi đạt A):

1. `TARGET=$(git rev-parse origin/main)` (SHA 40 ký tự).
2. Gọi `scripts/deploy/ci-gate.ts --sha "$TARGET"` — chỉ đọc GitHub API. Gate không tự pull/checkout.
3. Gate cho phép:
   - `git merge --ff-only "$TARGET"` (không dùng `git pull`).
   - Kiểm lại `git rev-parse HEAD` = `TARGET`; lệch → dừng.
4. Nếu `scripts/deploy.sh` đổi sau khi fast-forward → `exec` bản mới (giữ cơ chế `DEPLOY_REEXEC=1`).
   Bản mới chạy lại A + B từ đầu, **kể cả gọi lại CI gate cho TARGET**. Không có biến
   môi trường nào (ví dụ `NH_DEPLOY_GATE_SHA`) được dùng làm bằng chứng "đã kiểm tra CI"
   vì caller tự đặt được — đó là đường bypass gate (HIGH-02). Nếu `--force-ci` được dùng
   và gate vẫn đỏ, audit log ghi thêm một dòng cho lần gọi thứ hai (chấp nhận được).
   Nếu `origin/main` đã tiến tiếp trong lúc đó, script kiểm tra và deploy SHA mới, hoặc dừng nếu CI của SHA mới chưa xanh.
   Chỉ re-exec **một lần**: nếu sau lần re-exec đầu tiên script lại đổi (hash khác) → dừng deploy,
   không tiếp tục chạy phiên bản script cũ trên cây code mới.

Xác minh CI (fail-closed, không dựa vào "branch main xanh"):

- GitHub API:
  1. `GET /repos/ratrichero/NarrativeHealth/actions/runs?head_sha=<TARGET>&per_page=20`
     - Lọc run có **`name == "CI"` và `path == ".github/workflows/ci.yml"`** (định danh bằng
       file workflow, không chỉ tên hiển thị — workflow khác trùng tên "CI" bị loại) và
       `head_sha == TARGET` (so đủ 40 ký tự).
     - Không có run → **chặn**.
     - Có nhiều run (re-run, PR/push): lấy run **mới nhất** theo `created_at` (rồi `run_number`). Run mới nhất không đạt → **chặn**, kể cả khi run cũ xanh.
     - Yêu cầu `status == "completed"` và `conclusion == "success"`.
  2. `GET /repos/ratrichero/NarrativeHealth/actions/runs/<run_id>/jobs?per_page=50`
     - Kiểm **đủ 6 job bắt buộc**, mỗi job `conclusion == "success"`:
       1. `TypeScript (tsc --noEmit)`
       2. `ESLint (toàn repo)`
       3. `Env drift (.env.example ↔ env reads)`
       4. `Python backend (compile, import smoke, unittest)`
       5. `Jest (toàn repo)`
       6. `Integration (PostgreSQL 15)`
     - Job thiếu, `skipped`, `neutral`, `cancelled`, hoặc conclusion khác `success` → **chặn**.
     - Danh sách 6 job là hằng số trong `scripts/deploy/ci-gate.ts`. Nếu tên job trong `ci.yml` đổi, gate sẽ chặn cho tới khi danh sách được cập nhật (an toàn theo hướng fail-closed). Runbook ghi rõ điều này.
- **Ràng buộc theo đúng `workflow_run_id` của `TARGET`:** gate chọn đúng một run có
  `head_sha == TARGET` và `name == "CI"`; mọi dữ liệu job được đọc từ
  `/actions/runs/<run_id>/jobs` của chính run đó. Kết quả thành công của commit khác,
  branch khác, workflow khác hoặc run cũ hơn đều không được dùng thay thế.
- Gate ghi snapshot JSON vào `.deploy-state/ci-gate-last.json`: `sha`, `runId`,
  `runHeadSha`, `runStatus`, `conclusion`, `jobsOk`, `jobsTotal`, `missingJobs`, `badJobs`,
  `allow`, `reason`, `checked_at`, `repo`, `workflow`. Snapshot này là căn cứ để ghi
  audit log khi `--force-ci`.
- Snapshot là một phần của contract. Mã thoát của `ci-gate.ts`:
  - `0`: cho phép deploy.
  - `1`: CI chưa xanh / API lỗi / timeout — snapshot đã ghi `allow=false` + `reason`;
    đây là trường hợp duy nhất `--force-ci` được phép bỏ qua.
  - `2`: lỗi kỹ thuật — tham số sai, SHA không hợp lệ, hoặc **không ghi được snapshot
    bắt buộc**. `deploy.sh` dừng ngay; `--force-ci` **không** bỏ qua được mã 2.
- `--force-ci` chỉ chạy sau khi kiểm snapshot: file tồn tại, JSON parse được,
  `sha == TARGET`, `allow === false`, `reason` không rỗng. Sai một điều kiện → `die`,
  không deploy, không ghi audit log.
- Gate in một dòng kết quả: `[ci-gate] allow sha=<sha> run_id=<id> jobs=<ok>/<tong>`
  hoặc `[ci-gate] BLOCK sha=<sha> reason=<...>`.
- Không in token/header ra log.

### C. Hai loại force

| Cờ | Ý nghĩa | Ghi chú |
| --- | --- | --- |
| `--force` | Giữ nguyên: bỏ marker, làm lại install/build/restart | Không bypass CI gate |
| `--force-ci` | Bỏ qua kết quả CI gate cho lần deploy này | Bắt buộc có lý do và người phê duyệt khai báo |

Điều kiện `--force-ci`:
- `NH_DEPLOY_FORCE_REASON`: chuỗi, sau khi bỏ khoảng trắng phải ≥ 10 ký tự.
- `NH_DEPLOY_FORCE_BY`: chuỗi không rỗng (người phê duyệt khai báo).
- Thiếu một trong hai → dừng, không deploy.
- `--force-ci` **không** bỏ qua: điều kiện Git (A), lỗi migration, lỗi build, lỗi pm2 restart, lỗi smoke.

Audit log: `.deploy-state/force-overrides.log` (JSON Lines, mỗi lần bypass một dòng, append), gồm:
- `ts` (UTC, ISO 8601)
- `target_sha`, `branch`
- `ci_state`: trạng thái CI thực tế lúc kiểm tra (conclusion, run_id, job thiếu/lỗi, hoặc lỗi API/timeout)
- `os_user`: user hệ điều hành thực tế trên VPS (`id -un`)
- `ssh_client`: `SSH_CLIENT`/`SSH_CONNECTION` nếu có
- `declared_approver`: giá trị `NH_DEPLOY_FORCE_BY`
- `reason`: giá trị `NH_DEPLOY_FORCE_REASON`

Ghi chú trung thực: `declared_approver` là thông tin tự khai, không chứng minh danh tính. Bằng chứng thực tế là `os_user` + `ssh_client` (ai đã chạy lệnh trên VPS). Ai có quyền SSH vào `ubuntu` đều có thể bypass; muốn chặn hoàn toàn cần giới hạn quyền SSH (ngoài phạm vi NH-02).

### D. Migration fail phải dừng trước khi build

- `npx tsx scripts/migrate-raw.ts` (hoặc `bun`) fail → **exit 1 ngay**.
- Không chạy build, không restart pm2, không ghi `last-deploy.env`.
- **Không tự động rollback DB.** Migration có thể đã chạy một phần hoặc chứa thay đổi không thể đảo ngược.
- Log nêu rõ: code đã fast-forward tới SHA nào, migrate fail ở bước nào, cần kiểm tra `_raw_migrations` và file SQL lỗi. Lần chạy sau `migrate-raw.ts` bỏ qua file đã ghi nên chạy lại an toàn.
- Trạng thái code trên VPS sẽ là SHA mới trong khi bản build/pm2 vẫn là bản cũ. Đây là trạng thái có chủ ý: script dừng và báo lỗi, không ghi marker để lần sau tự chạy lại.

### E. PM2 restart và smoke test sau deploy

Đánh giá `scripts/deploy/smoke-admin.sh` hiện tại (không sửa file này):
- Kiểm 3 việc: `GET /api/health` (mong 200), `GET /admin/login` (mong 200), `POST /api/auth/login` same-origin (mong không phải 403 CSRF và không phải 000 không kết nối).
- Phân biệt lỗi: in thông điệp riêng cho lỗi CSRF (`bị CSRF chặn (403)`) và lỗi không kết nối (`không kết nối được`); exit 1 nếu có lỗi.
- Thiếu sót: **curl không có `--max-time`**, có thể treo vô hạn. Không kiểm FastAPI.

Thiết kế trong `deploy.sh`:
- Chạy smoke khi có ít nhất một pm2 restart thành công (Next hoặc FastAPI) hoặc khi `--force`.
- Bọc bằng timeout tổng: `timeout 30s bash scripts/deploy/smoke-admin.sh` (cấu hình `SMOKE_TIMEOUT_SECONDS`, mặc định 30). Timeout → exit 124 → coi là fail.
- `SMOKE_BASE_URL` mặc định `http://127.0.0.1:3000`.
- Ghi toàn bộ output vào `.deploy-state/last-smoke.log` (và in ra log deploy) kèm thời gian.
- Nếu FastAPI được restart: probe trực tiếp FastAPI trên loopback
  `GET ${FASTAPI_HEALTH_URL:-http://127.0.0.1:8000/api/health}` với `curl --max-time 5 -fsS`.
  FastAPI có shape riêng: `{"status":"ok","service":"narrative-health-dashboard"}`
  (Next `GET /api/health` trả `{ ok: ... }`). Probe chỉ đạt khi HTTP 200 **và** body đúng
  `status == "ok"` **và** `service == "narrative-health-dashboard"` — nhờ vậy không thể
  "đi nhầm" sang Next.js/Nginx cùng đường dẫn `/api/health`.
  Output ghi riêng vào `.deploy-state/last-fastapi-probe.log` (thời gian, URL, HTTP/exit).
- Bất kỳ lỗi nào (pm2 restart fail, smoke fail, timeout, FastAPI probe fail) → **exit 1**, log nêu rõ deploy không thành công.
- **Không tự động rollback code** sau smoke fail, vì migration vừa chạy có thể không tương thích bản cũ. Rollback là thao tác thủ công có người quyết định (runbook sẽ có các bước kiểm tra).
- `.deploy-state/pending-restarts` giữ nguyên cơ chế hiện tại để lần sau thử restart lại.
- `last-deploy.env` chỉ ghi khi mọi bước thành công. Nếu smoke fail, marker vẫn là bản cũ → lần chạy sau tự build/restart lại (tự chữa).

### F. Xử lý GitHub API (fail-closed)

| Tình huống | Quyết định |
| --- | --- |
| Không có workflow run cho SHA | Chặn |
| Run đang `queued`/`in_progress`/`requested` | Chặn |
| `conclusion` là `failure`, `cancelled`, `timed_out`, `action_required`, `startup_failure`, `stale`, `skipped`, `neutral` | Chặn |
| Thiếu 1 trong 6 job, hoặc job `skipped`/không `success` | Chặn |
| Nhiều run cùng SHA, run mới nhất không thành công | Chặn |
| HTTP khác 200 (kể cả 403/429 hết quota) | Chặn |
| Lỗi mạng, không phân giải DNS, timeout (mặc định 10s/lần gọi) | Chặn |
| JSON lỗi/không đúng cấu trúc | Chặn |
| Không xác định được SHA | Dừng trước khi gọi API |

- Chỉ `--force-ci` (đủ lý do + người khai báo) được bỏ qua, và có audit log.
- Token: **không bắt buộc**. Repo hiện public nên đọc được không cần token (giới hạn 60 request/giờ/IP; mỗi deploy dùng 2 request).
- Nếu sau này repo thành private hoặc cần quota cao: thêm `GITHUB_TOKEN` (fine-grained, chỉ quyền đọc Actions/Checks) vào `.env` VPS; gate chỉ gửi header khi biến có mặt. Chưa thêm vào `.env.example` ở bước này.

---

## 4. Luồng deploy mới (tóm tắt)

```
0. Kiểm tra Git: branch=main, sạch, không merge/rebase, không commit chưa push,
   HEAD là tổ tiên của origin/main            → sai: exit 1
1. TARGET = origin/main SHA
2. CI gate cho TARGET                          → chặn: exit 1 (trừ --force-ci hợp lệ)
3. git merge --ff-only TARGET; kiểm HEAD==TARGET → lệch: exit 1
   (nếu deploy.sh đổi → exec bản mới, chạy lại từ bước 0)
4. deps → migrate (fail: exit 1) → build (fail: exit 1) → pm2 restart (fail: exit 1)
5. smoke + FastAPI probe (fail: exit 1)
6. Ghi last-deploy.env, xóa pending-restarts
```

---

## 5. File dự kiến sửa

| File | Mục đích |
| --- | --- |
| `scripts/deploy.sh` | Điều phối: kiểm tra Git, gọi gate, pin SHA, `--force-ci` + log, dừng khi migrate/restart/smoke fail, smoke sau restart |
| `scripts/deploy/ci-gate.ts` (mới) | Logic gate thuần + CLI gọi GitHub API (dùng `fetch` có sẵn của Node, chạy bằng `npx tsx`) |
| `scripts/__tests__/ci-gate.test.ts` (mới) | Unit test gate (mock fetch) |
| `docs/OPS_RUNBOOK.md` | Quy tắc gate, cờ `--force-ci`, audit log, smoke tự động, rollback thủ công, cập nhật danh sách job khi `ci.yml` đổi |
| `docs/NH-02_DEPLOYMENT_GOVERNANCE_AUDIT.md` (mới) | Tài liệu này |

Không sửa: `ci.yml`, `smoke-admin.sh`, code sản phẩm P3/P4/P5/P6/Radar, `.env.example` (chưa cần), workflow hay script vận hành khác.

---

## 6. Test cases (`scripts/__tests__/ci-gate.test.ts`)

Gate là hàm thuần nhận dữ liệu API (đã được mock), trả về `{ allow, reason, ... }`. CLI mỏng chỉ gọi `fetch` rồi truyền vào hàm.

| # | Trường hợp | Kỳ vọng |
| --- | --- | --- |
| 1 | Run CI completed/success, đủ 6 job success, đúng SHA | Cho phép |
| 2 | `conclusion=success` nhưng 1 job `skipped` | Chặn |
| 3 | `conclusion=success` nhưng thiếu 1 job bắt buộc | Chặn |
| 4 | Job có `conclusion=failure` | Chặn |
| 5 | Run `failure` / `cancelled` / `timed_out` / `action_required` / `startup_failure` | Chặn |
| 6 | Run `queued` / `in_progress` / `requested` | Chặn |
| 7 | Không có run nào cho SHA | Chặn |
| 8 | Run có `head_sha` khác `TARGET` | Chặn |
| 9 | Workflow khác tên `CI` xanh, không có run `CI` | Chặn |
| 10 | 2 run cùng SHA: run mới nhất fail, run cũ success | Chặn |
| 11 | 2 run cùng SHA: run mới nhất success | Cho phép |
| 12 | API trả 500 / 403 / 429 (hết quota) | Chặn |
| 13 | `fetch` ném lỗi mạng / timeout (AbortSignal) | Chặn |
| 14 | JSON lỗi hoặc thiếu field | Chặn |
| 15 | `--force-ci` thiếu reason hoặc reason < 10 ký tự | Chặn (CLI) |
| 16 | `--force-ci` thiếu `NH_DEPLOY_FORCE_BY` | Chặn (CLI) |
| 17 | `--force-ci` đủ reason + approver, CI đỏ | Cho phép, trả snapshot CI để ghi audit log |
| 18 | Không có `GITHUB_TOKEN` | Không gửi header Authorization; vẫn hoạt động |

Kiểm tra shell (không chạy `deploy.sh` thật trong test):
- `bash -n scripts/deploy.sh` pass.
- Rà các nhánh: sai branch, tree bẩn, có `MERGE_HEAD`, có commit chưa push, `HEAD != TARGET`, gate chặn, migrate fail, restart fail, smoke fail, `--force` không bypass gate, `--force-ci` ghi log.
- Thử trên VPS bằng một commit đã biết đỏ/xanh (sau khi được duyệt deploy).

Note: jest `testMatch` chỉ chạy `**/__tests__/**/*.test.{ts,tsx}` nên `scripts/__tests__/ci-gate.test.ts` sẽ tự chạy trong job `Jest (toàn repo)`.

---

## 7. Tiêu chí nghiệm thu

- SHA có CI đỏ/đang chạy/không có run **không** deploy được (exit ≠ 0, không build, không migrate, không restart).
- SHA có CI xanh đủ 6 job deploy được; `HEAD` sau deploy đúng bằng SHA đã kiểm tra.
- API lỗi, timeout, hết quota → dừng.
- Branch khác `main`, tree bẩn, merge/rebase dang dở, commit chưa push → dừng.
- Migration fail → dừng trước build; không có thay đổi DB tự động nào ngoài chính migration đã chạy.
- pm2 restart fail hoặc smoke fail → exit ≠ 0, log rõ, không tự rollback.
- `--force-ci` chỉ chạy khi đủ lý do + người khai báo; mỗi lần có 1 dòng audit log.
- `--force` giữ nguyên hành vi cũ, không bypass CI.
- Unit test gate pass; `npm run lint`, `npm run typecheck`, Jest toàn repo, CI 6/6 xanh.
- Runbook cập nhật đầy đủ.

---

## 8. Không làm trong NH-02

- Không tách deploy thành hệ thống/service mới.
- Không đổi P3/P4/P5/P6, Radar, logic sản phẩm.
- Không tự động rollback DB hay code.
- Không đổi `smoke-admin.sh`, `ci.yml`, workflow khác, watchdog, backup.
- Không thêm token GitHub khi chưa cần.
- Không giới hạn quyền SSH (ghi nhận là giới hạn còn lại của cơ chế).

---

## 9. Quyết định đã chốt (duyệt 2026-12-24)

1. **Smoke test:** chỉ chạy sau lần deploy **có restart PM2** (Next hoặc FastAPI) hoặc khi `--force`.
   Deploy không restart service nào thì không chạy lại smoke. Smoke xác nhận phiên bản vừa được đưa vào hoạt động.
2. **Không deploy SHA cũ:** luồng thường chỉ deploy đúng `origin/main` mới nhất đã fetch và đã qua CI gate.
   Không có tham số `--target`. `--force-ci` chỉ bỏ qua kết quả CI cho SHA mới nhất đó, không dùng để chọn SHA tùy ý.
   Khôi phục phiên bản cũ là quy trình rollback thủ công riêng, phải kiểm tra tương thích schema.
3. **FastAPI probe:** có, khi FastAPI được restart. Probe thất bại/timeout → exit ≠ 0. Không tự rollback code hoặc database.
4. **`next-env.d.ts`:** không tự restore. Hiện file bị ignore nên không gây dirty; nếu sau này được track và bị sửa thì dừng deploy (xem §3.A.3).
5. **Xác minh CI:** theo đúng `workflow_run_id` gắn với `TARGET` SHA (xem §3.B).

Các điểm trên đã được ghi vào thiết kế và bản triển khai.

## 10. Lịch sử review

**Vòng 1 (Architect review, 2026-12-24)** — không có BLOCKER; 4 MEDIUM + 1 LOW đã sửa:

| Mã | Nội dung | Sửa |
| --- | --- | --- |
| MEDIUM-01 | Ghi snapshot CI lỗi nhưng gate vẫn cho deploy | `--capture` fail → CLI trả exit 1; có test cho trường hợp này |
| MEDIUM-02 | Chọn workflow chỉ theo `name` | Yêu cầu thêm `path == ".github/workflows/ci.yml"` (hằng số `CI_WORKFLOW_PATH`) |
| MEDIUM-03 | PM2 restart một phần chưa log đủ | Log rõ từng service: `restart=yes/no`, `status=ok/FAILED`, pending flags; runbook mục 1.3 nêu trạng thái hai phiên bản |
| MEDIUM-04 | `git rev-list` lỗi bị thay bằng `0` | Lỗi hoặc kết quả không phải số → dừng deploy |
| LOW-01 | Trạng thái tài liệu chưa đồng bộ | Cập nhật phần đầu tài liệu (Design approved · Implementation complete · Independent review pending · VPS validation pending) |

**Vòng 2 (Architect review, 2026-12-24)** — 1 HIGH + 2 MEDIUM đã sửa:

| Mã | Nội dung | Sửa |
| --- | --- | --- |
| HIGH-01 | `--force-ci` bypass cả lỗi ghi snapshot | `ci-gate.ts` tách mã thoát: `1` = CI chưa xanh/API lỗi (có snapshot) → force được; `2` = lỗi kỹ thuật/không ghi được snapshot → `deploy.sh` die, không bypass. Thêm kiểm snapshot trước khi ghi audit log: tồn tại, parse được, `sha == TARGET`, `allow === false`, `reason` khác rỗng |
| MEDIUM-05 | `git status` lỗi bị hiểu nhầm là tree sạch | `git status --porcelain` lỗi → `die` |
| MEDIUM-06 | Script đổi lần nữa sau re-exec đầu tiên | Dừng deploy thay vì chạy tiếp bản cũ |

**Vòng 3 (Architect review, 2026-12-24)** — 1 HIGH đã sửa:

| Mã | Nội dung | Sửa |
| --- | --- | --- |
| HIGH-02 | Caller tự đặt `NH_DEPLOY_GATE_SHA=<TARGET>` để bỏ qua CI gate | Xóa hoàn toàn cơ chế tin biến môi trường; gate LUÔN chạy cho `TARGET`, kể cả sau self-reexec. Thêm test tích hợp `deploy.sh` (fake repo + stub npx/pm2/npm/curl) cho: env giả không bỏ qua gate, CI đỏ bị chặn, `--force-ci` hợp lệ mới qua + audit log, bootstrap re-exec gọi gate lại đúng SHA |

**Vòng 4 (Architect review, 2026-12-24)** — không có BLOCKER; HIGH-02 xác nhận đúng, có
integration test chạy `deploy.sh` thật trong Git repo tạm (8 test). Quyết định:
**APPROVED — STAGING ONLY**.

| Mã | Nội dung | Sửa / trạng thái |
| --- | --- | --- |
| LOW-01 | Trạng thái review trong tài liệu chưa đồng bộ | Cập nhật đầu tài liệu và phần lịch sử review (mục này) |
| MEDIUM-01 | Integration test chưa phủ migration fail, PM2 partial fail, smoke timeout, FastAPI body sai, capture fail + `--force-ci` | Đưa vào 10 tình huống staging validation bên dưới |

## 11. Staging validation checklist — BỎ QUA

Ngày 2026-12-25, Architect cho phép bỏ staging và deploy thẳng production. Bảng dưới
đây giữ lại làm tham chiếu; không tình huống nào được chạy trên staging riêng.

Staging phải có **DB riêng** và **PM2 process riêng**, không dùng chung production.
Chưa kiểm chứng tình huống nào cho đến khi có staging host.

### Cách cô lập (chưa thực hiện — cần host staging)

- **Host:** VM/VPS riêng, không phải production `168.138.179.192`; hoặc máy local có
  PostgreSQL + PM2. Sandbox hiện tại không có `postgres`, `pm2` hay `docker`.
- **DB:** PostgreSQL riêng (instance/container riêng, database + user riêng cho staging).
  `.env` của repo staging trỏ `DATABASE_URL` vào DB staging; không trỏ DB production.
  Trước khi chạy, đối chiếu tên DB/port để chắc chắn không phải DB production.
- **PM2:** dùng `PM2_HOME` riêng (ví dụ `$HOME/.pm2-staging`) hoặc user OS riêng,
  để daemon PM2 không chung với production. Process trong staging vẫn tên
  `nextjs-dashboard` / `fastapi-backend` như `deploy.sh` yêu cầu.
- **Port:** staging chạy cổng mặc định 3000 (Next) / 8000 (FastAPI); `deploy.sh`
  override được probe bằng `FASTAPI_HEALTH_URL`. Vì vậy staging phải ở host riêng.
- **Git/CI:** `deploy.sh` lấy `TARGET` từ `origin/main`. Repo staging có thể trỏ
  `origin` tới một bare repo nội bộ (main = commit cần thử) và đặt `CI_GATE_REPO`
  cho `ci-gate.ts` trỏ `ratrichero/NarrativeHealth`; nhờ vậy thử được cả SHA CI đỏ
  (`c7f96f1…`) lẫn SHA CI xanh (`ea00fa7…`) mà không cần push gì lên GitHub.
- **Không** dùng VPS production để thử migration lỗi, PM2 restart lỗi hay smoke lỗi.

| # | Tình huống | Kỳ vọng | Kết quả |
| --- | --- | --- | --- |
| 1 | CI xanh, đúng SHA | Deploy xong; `HEAD == TARGET`; marker được ghi | chưa chạy |
| 2 | CI đỏ, không force | Dừng trước migration, build, PM2 | chưa chạy |
| 3 | CI đỏ, `--force-ci` hợp lệ | Deploy tiếp; audit log đúng SHA + lý do | chưa chạy |
| 4 | Capture không ghi được + `--force-ci` | Dừng; không audit log; không migration | chưa chạy |
| 5 | Migration thất bại | Không build, restart hay ghi marker thành công | chưa chạy |
| 6 | PM2 restart một phần thất bại | Log rõ service thành công/thất bại; không ghi marker | chưa chạy |
| 7 | Smoke timeout hoặc HTTP lỗi | Deploy báo thất bại; không ghi marker | chưa chạy |
| 8 | FastAPI HTTP 200 nhưng body sai | Probe thất bại | chưa chạy |
| 9 | Bootstrap/re-exec | Gate chạy lại đúng SHA trước migration | chưa chạy (mới kiểm chứng bằng integration test giả lập) |
| 10 | Caller giả biến môi trường | Không biến caller nào bỏ qua được CI gate | chưa chạy (mới kiểm chứng bằng integration test giả lập) |

Ghi chú: test chỉ chứng minh logic + orchestration trong môi trường giả lập,
không thay thế kiểm chứng vận hành.

### Ghi nhận từ deploy production đầu tiên (2026-12-25)

Architect đã cho phép bỏ staging, deploy thẳng production. Kết quả lần đầu:

- Bootstrap từ script cũ (`c7f96f1`): script cũ pull về `8edd8cd`, tự re-exec nhưng truyền
  thêm một tham số rỗng (`"${1:-}"`), script mới từ chối tham số rỗng và dừng trước
  migration/build/restart. Chạy lại `bash scripts/deploy.sh` thì đi tiếp bình thường.
  Đây là lỗi của script cũ (một lần duy nhất khi nâng cấp), không phải của NH-02.
- Deploy lần 2: gate cho phép (`run_id=51714687609`, 6/6 job), migration OK, build OK,
  PM2 restart `nextjs-dashboard` + `fastapi-backend` OK, smoke OK. **Probe FastAPI fail
  (exit 7)** vì FastAPI mới restart chưa mở port 8000 sau 2 giây (curl ngay lập tức);
  probe lúc đó chạy 1 lần, không thử lại → deploy dừng, không ghi marker.
- Sửa: probe FastAPI thử lại tối đa `FASTAPI_PROBE_ATTEMPTS` lần (mặc định 15), cách
  nhau 1s; mỗi lần ghi `try=n/15` vào `last-fastapi-probe.log`; vẫn fail-closed nếu hết
  lượt hoặc body sai. Thêm integration test cho tình huống port chưa mở.

- **Deploy lần 3 (sau khi sửa probe, commit `eb24755`, CI run `51717958621` 6/6 xanh):**
  **THÀNH CÔNG** (`rc=0`, 157s). Log: precheck OK → gate allow `eb24755` 6/6 →
  fast-forward `8edd8cd5..eb24755b` → script đổi → re-exec → gate chạy lại lần 2 cho
  `eb24755` (allow 6/6) → migration (`all migrations up to date`) → build Next OK →
  PM2 restart `nextjs-dashboard` + `fastapi-backend` OK → smoke 3/3 PASS →
  FastAPI probe OK ở **try=4/15** (try 1–3 exit 7) → ghi marker.
- **Xác minh trên VPS sau deploy:** `HEAD=eb24755`, cây git sạch;
  `last-deploy.env` có `PREV_COMMIT=eb24755b`, `LAST_RUN=2026-12-25T03:47:27+00:00`;
  `ci-gate-last.json` tồn tại; không có `force-overrides.log`;
  `http://127.0.0.1:3000/api/health` → `{"ok":true}` 200;
  `http://127.0.0.1:8000/api/health` → `{"status":"ok","service":"narrative-health-dashboard"}` 200;
  PM2: `nextjs-dashboard` (restarts=61), `fastapi-backend` (restarts=49) đều `online`.
- Trước deploy, 2 file `.env.bak*` untracked trong repo VPS được **chuyển** (không xóa)
  sang `/home/ubuntu/env-backups/` (quyền 700) để cây git sạch.

**Lưu ý vận hành:** nếu PM2 restart báo lỗi giữa chừng, xem log service và không tự
rollback; deploy lần sau sẽ thấy marker cũ nên tự build/restart/migration lại.

## 12. Kế hoạch staging validation — không thực hiện (đã bỏ staging)

Mục này là kế hoạch lập trước đó; ngày 2026-12-25 Architect quyết định bỏ staging.
Không chạy tình huống nào trong mục này. Các tình huống lỗi vận hành (migration fail,
PM2 partial, smoke timeout, FastAPI body sai) vẫn chỉ được chứng minh ở mức unit +
integration test giả lập (53 test), chưa thử trên môi trường vận hành thật.

Tài liệu này là kế hoạch. Chưa chạy tình huống nào. Không dùng VPS production
(`168.138.179.192`) cho bất kỳ bước nào dưới đây.

### 12.1 Điều kiện tiên quyết

1. **Host staging riêng** (VM/VPS hoặc máy local) có: `git`, Node 22/24, `npm`,
   PostgreSQL, `pm2`, `curl`, `timeout`, `python3` (nếu chạy FastAPI thật).
2. **NH-02 đã được commit + push và CI 6/6 xanh** (chỉ sau khi Architect cho phép;
   hiện chưa được phép). Lý do: gate chỉ chứng nhận SHA có run `CI` trên GitHub.
   Gọi `NH02_SHA` = SHA đó.
3. Gọi `OLD_SHA` = `ea00fa740a185e057a7a0923496885900b31be6c` (commit trước NH-02,
   CI xanh — dùng cho kịch bản bootstrap).
4. Không có run `CI` đỏ gắn với code NH-02 trên GitHub. Tình huống CI đỏ dùng
   **SHA không có run** (commit local đẩy vào mirror: gate chặn với lý do
   `no "CI" run of .github/workflows/ci.yml for sha …`). Phần
   `conclusion=failure` đã được unit test + integration test giả lập chứng minh;
   nếu muốn thử đỏ thật: dùng fork có Actions bật, đặt `CI_GATE_REPO=owner/fork`.

### 12.2 Cô lập DB / PM2 / repo

```bash
# Biến dùng chung cho mọi kịch bản (đặt trong ~/stage-env.sh)
export PM2_HOME="$HOME/.pm2-staging"          # daemon PM2 riêng, không chung production
export DEPLOY_DIR="$HOME/nh-staging"          # repo staging riêng
export MIRROR="$HOME/nh-origin.git"           # bare mirror làm origin
export CI_GATE_REPO="ratrichero/NarrativeHealth"
export OUT="/tmp/nh-staging-logs"
```

- **Postgres riêng** (instance/container riêng trên host staging):
  ```bash
  sudo -u postgres psql -c "CREATE USER nh_staging WITH PASSWORD '<staging-pw>';"
  sudo -u postgres psql -c "CREATE DATABASE narrativehealth_staging OWNER nh_staging;"
  ```
  Trong `$DEPLOY_DIR/.env` (không tracked): `DATABASE_URL=postgres://nh_staging:<staging-pw>@127.0.0.1:5432/narrativehealth_staging`.
  Kiểm tra trước khi chạy:
  ```bash
  psql "$DATABASE_URL" -Atc "select current_database()||' @ '||inet_server_addr()"
  # phải in: narrativehealth_staging @ ... — nếu ra tên DB production thì DỪNG.
  ```
- **PM2 riêng:** `PM2_HOME=$HOME/.pm2-staging` tạo daemon riêng. Process đặt tên
  `nextjs-dashboard` và `fastapi-backend` (deploy.sh yêu cầu). Kiểm tra:
  ```bash
  PM2_HOME=$PM2_HOME pm2 jlist | node -e '...in tên + pm_uptime...'
  ```
  Không chạy `pm2` nào nếu chưa export `PM2_HOME` staging.
- **Repo + mirror** (để thử nhiều `TARGET` mà không push gì lên GitHub):
  ```bash
  git clone --mirror https://github.com/ratrichero/NarrativeHealth.git "$MIRROR"
  git clone "$MIRROR" "$DEPLOY_DIR"
  # .env staging đặt trong $DEPLOY_DIR/.env (gitignored)
  ```
- **Start process lần đầu** (trước kịch bản 1): build + start Next và FastAPI
  theo cách giống production nhưng trong `PM2_HOME` staging; lưu baseline:
  ```bash
  PM2_HOME=$PM2_HOME pm2 save >/dev/null
  PM2_HOME=$PM2_HOME pm2 jlist > "$OUT/../pm2-baseline.json"
  ```

### 12.3 Khung chạy và thu log

```bash
mkdir -p "$OUT"
set_main()  { git -C "$MIRROR" update-ref refs/heads/main "$1"; }
reset_work(){ git -C "$DEPLOY_DIR" fetch origin main --quiet && git -C "$DEPLOY_DIR" reset --hard origin/main --quiet; }
run_case()  { # run_case <ten> [args...]
  local name="$1"; shift
  ( cd "$DEPLOY_DIR" && bash scripts/deploy.sh "$@" ) 2>&1 | tee "$OUT/$name.log"
  echo "EXIT=${PIPESTATUS[0]}" | tee -a "$OUT/$name.log"
}
```

Mỗi kịch bản ghi vào báo cáo: `EXIT=`, `HEAD=$(git -C $DEPLOY_DIR rev-parse HEAD)`,
`ls -l $DEPLOY_DIR/.deploy-state/`, `tail -n 2 .deploy-state/force-overrides.log`
(nếu có), tên file log. **Không xóa log.** Giữa các kịch bản: khôi phục `.env`,
`set_main` về `NH02_SHA`, `reset_work`, khôi phục process PM2 bị xóa/stop.

### 12.4 Lệnh cho từng tình huống (điền kết quả vào bảng mục 11)

| # | Chuẩn bị | Lệnh | Tiêu chí đạt |
| --- | --- | --- | --- |
| 1 | `set_main $NH02_SHA`; `reset_work`; `.env` staging | `run_case 01-ci-green` | `EXIT=0`; log `[ci-gate] allow … run_id=… jobs=6/6`; `HEAD == NH02_SHA`; `last-deploy.env` có `TARGET_SHA=NH02_SHA` |
| 2 | `set_main $RED_SHA` (commit local không có run trên GitHub, là con của `NH02_SHA`); `reset_work --hard` về `NH02_SHA` nhưng vẫn là ancestor của `origin/main` | `run_case 02-ci-red` | `EXIT=1`; log `CI gate CHẶN`; `HEAD` vẫn là `NH02_SHA`; không có migration/build/PM2 mới; không `force-overrides.log` |
| 3 | như #2 | `NH_DEPLOY_FORCE_REASON="staging case 3 force-ci approved" NH_DEPLOY_FORCE_BY="staging-tester" run_case 03-ci-red-force --force-ci` | `EXIT=0`; `force-overrides.log` có đúng 1 dòng mới: `target_sha == RED_SHA`, `declared_approver`, `reason`, `ci_state.allow=false`, `os_user`; sau đó mới migration |
| 4 | như #2, thêm `mkdir -p .deploy-state/ci-gate-last.json` (để gate không ghi được snapshot) | `… --force-ci` + reason/by hợp lệ; `run_case 04-capture-fail-force` | `EXIT=1`; log `cannot write required capture`; **không** thêm dòng `force-overrides.log`; không migration; sau đó `rmdir .deploy-state/ci-gate-last.json` |
| 5 | `set_main $NH02_SHA`; `reset_work`; `cp .env .env.bak`; sửa `DATABASE_URL` thành sai mật khẩu (cùng host/DB staging) | `run_case 05-migration-fail` | `EXIT=1`; log migration FAILED; `.next/BUILD_ID` không đổi; `pm_uptime` của 2 process không đổi; không `last-deploy.env` mới. Khôi phục `mv .env.bak .env` |
| 6 | như #1; xóa một process: `PM2_HOME=$PM2_HOME pm2 delete fastapi-backend` (chỉ staging) | `run_case 06-pm2-partial` | `EXIT=1`; log có `nextjs-dashboard: restart=yes (status=ok)` và `fastapi-backend: restart=no (status=FAILED)` + `PENDING_PY_RESTART=1`; không marker; không smoke/probe. Khôi phục: start lại FastAPI trong `PM2_HOME` staging, xóa `pending-restarts` |
| 7a | như #1; tạo stub timeout bằng `BASH_ENV` (không sửa repo): `printf 'timeout() { return 124; }\n' > /tmp/stage-timeout.sh` | `BASH_ENV=/tmp/stage-timeout.sh run_case 07a-smoke-timeout` | `EXIT=1`; log `smoke test TIMEOUT`; không marker |
| 7b | như #1; stub `curl` trả lỗi cho URL Next `127.0.0.1:3000`: `printf 'curl() { case " $* " in *"3000"*) return 22 ;; esac; command curl "$@"; }\n' > /tmp/stage-curl-fail.sh` | `BASH_ENV=/tmp/stage-curl-fail.sh run_case 07b-smoke-http-fail` | `EXIT=1`; log `smoke test FAIL`; không marker |
| 8 | như #1; stub `curl` trả HTTP 200 nhưng body sai cho FastAPI: `printf 'curl() { case "$*" in *8000/api/health*) printf '\''{"status":"ok"}'\''; return 0 ;; esac; command curl "$@"; }\n' > /tmp/stage-curl-body.sh` | `BASH_ENV=/tmp/stage-curl-body.sh run_case 08-fastapi-bad-body` | `EXIT=1`; log `FastAPI probe FAIL`; `last-fastapi-probe.log` có body `{"status":"ok"}`; không marker |
| 9 | `set_main $NH02_SHA`; `git -C $DEPLOY_DIR reset --hard $OLD_SHA` (branch `main`, tree sạch, `OLD_SHA` là ancestor của `NH02_SHA`); `rm -f .deploy-state/last-deploy.env` (tránh “already up to date”) | `run_case 09-bootstrap` | `EXIT=0`; log `kiểm tra CI cho <NH02_SHA:7>` xuất hiện **2 lần** (script cũ + script mới); migration chỉ chạy sau lần 2; `HEAD == NH02_SHA` |
| 10 | như #2 (`RED_SHA`) | `NH_DEPLOY_GATE_SHA=$RED_SHA run_case 10-fake-env` | `EXIT=1`; log vẫn gọi CI gate (1 lần); không `force-overrides.log`; không migration |

Ghi chú kỹ thuật:

- Stub bằng `BASH_ENV` hoạt động vì `deploy.sh` chạy bằng bash không tương tác và
  `deploy.sh` prepend các thư mục node vào `PATH` (stub bằng file trên `PATH` sẽ bị che).
  Không sửa file nào trong repo staging khi dùng `BASH_ENV`.
- `RED_SHA`: tạo commit local trong `$DEPLOY_DIR` trên `NH02_SHA` (ví dụ commit rỗng),
  đẩy vào mirror (`git -C $DEPLOY_DIR push origin main`), ghi lại SHA; commit này không
  tồn tại trên GitHub nên gate chặn vì không có run nào cho SHA đó.
- Kịch bản 5/6/7/8 làm thay đổi trạng thái staging: khôi phục xong mới chạy kịch bản kế tiếp.
- Sau khi chạy đủ: điền bảng mục 11, lưu `$OUT/*.log` + `pm2-baseline.json`,
  gửi Architect review; chưa xóa staging, chưa deploy production, chưa đóng NH-02.
