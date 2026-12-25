# Ops runbook — NarrativeHealth

Chạy trực tiếp `next start` bằng pm2 trên VPS (`http://<IP>:3000`), **không có nginx**.
Tài liệu này là checklist cho một lần deploy và cho các sự cố hay gặp.

## 1. Deploy

```bash
cd /path/to/NarrativeHealth
git pull --ff-only
npm ci --no-audit --no-fund
npm run check:migrations
npm run build
pm2 restart narrative-health
```

`npm run check:migrations` chặn trường hợp một migration bị rơi khỏi commit
(đã từng xảy ra với `0044_unique_coins_watchlist_public.sql`).

Trên VPS nên dùng `bash scripts/deploy.sh` thay cho chuỗi lệnh trên. Script chạy
migration ở mọi lần deploy. Khi có code mới (fast-forward, hoặc `HEAD` khác lần deploy
trước) script luôn build lại và restart cả hai tiến trình pm2.

### NH-02 — CI gate và quy trình deploy

Tài liệu thiết kế: `docs/NH-02_DEPLOYMENT_GOVERNANCE_AUDIT.md`.

**Trạng thái (2026-12-25):** staging được chủ dự án quyết định bỏ qua; VPS production
được dùng làm môi trường kiểm thử và xác nhận vận hành. Deploy lần 3 thành công
(commit `eb24755`, 157 giây, gate chạy 2 lần, smoke 3/3, FastAPI probe try 4/15).
Chi tiết lịch sử và bằng chứng ở tài liệu NH-02 (mục 11–16).

- **Điều kiện Git (fail-closed):** phải đang ở branch `main`, working tree sạch
  (không sửa/stage/untracked gì; script **không** tự restore file, kể cả
  `next-env.d.ts` — file này đang bị ignore nên không gây dirty), không có
  merge/rebase/cherry-pick/bisect dang dở, không có commit local chưa push,
  `HEAD` phải là tổ tiên của `origin/main`. Sai điều kiện nào → dừng, `exit 1`.
- **CI gate đúng SHA:** script fetch `origin/main`, lấy `TARGET` = SHA mới nhất,
  rồi gọi `npx tsx scripts/deploy/ci-gate.ts --sha "$TARGET"`.
  Gate cho phép **chỉ khi** run mới nhất của workflow `CI` (`name == "CI"` **và**
  `path == ".github/workflows/ci.yml"`) có `head_sha == TARGET`,
  `status=completed`, `conclusion=success`, và **đủ 6 job** (`TypeScript`,
  `ESLint`, `Env drift`, `Python backend`, `Jest`, `Integration`) đều `success`.
  Không có run, đang chạy, fail, cancelled, skipped, thiếu job, API lỗi/timeout/
  hết quota → chặn. Gate ghi snapshot `.deploy-state/ci-gate-last.json`. Mã thoát:
  `0` cho phép; `1` CI chưa xanh/API lỗi (snapshot `allow=false` đã ghi — chỉ trường
  hợp này `--force-ci` bỏ qua được); `2` lỗi kỹ thuật hoặc không ghi được snapshot —
  dừng deploy, `--force-ci` không bỏ qua được.
  Kết quả của commit khác, workflow khác hoặc run cũ hơn không được dùng thay thế.
- **Không deploy SHA cũ:** sau khi gate cho phép, script `git merge --ff-only `
  đúng `TARGET` rồi kiểm lại `HEAD == TARGET`. Không có tham số chọn SHA khác.
  Rollback là quy trình thủ công riêng (xem mục 1.3).
- **Đổi tên job trong `ci.yml`:** phải cập nhật `REQUIRED_CI_JOBS` trong
  `scripts/deploy/ci-gate.ts`, nếu không gate sẽ chặn mọi deploy (cố ý).
- **`--force`:** giữ nghĩa cũ (bỏ marker, làm lại mọi bước). **Không** bypass CI gate.
- **`--force-ci`:** bỏ qua CI gate cho SHA mới nhất của `origin/main`. Bắt buộc:
  - `NH_DEPLOY_FORCE_REASON` (≥ 10 ký tự, sau khi bỏ khoảng trắng)
  - `NH_DEPLOY_FORCE_BY` (người phê duyệt khai báo)
  Trước khi ghi log, script kiểm snapshot: tồn tại, parse được, `sha == TARGET`,
  `allow === false`, `reason` khác rỗng; sai thì dừng deploy.
  Mỗi lần dùng ghi 1 dòng JSON vào `.deploy-state/force-overrides.log`: thời gian,
  `target_sha`, branch, `ci_state` (snapshot gate), `os_user` (user OS thật trên VPS),
  `ssh_client`, `declared_approver`, `reason`. `declared_approver` là tự khai;
  bằng chứng thật là `os_user` + `ssh_client` (ai đã chạy lệnh).
  Ví dụ: `NH_DEPLOY_FORCE_REASON="CI runner down, da kiem tra thu cong" NH_DEPLOY_FORCE_BY="admin" bash scripts/deploy.sh --force-ci`.
  `--force-ci` không bỏ qua điều kiện Git, migration, build, restart hay smoke.
- **Dừng khi lỗi:** migration fail → `exit 1` trước build (không tự rollback DB);
  build fail → giữ `.next` cũ, `exit 1`; pm2 restart fail → `exit 1` (ghi
  `pending-restarts` để lần sau thử lại; log ghi rõ service nào đã restart
  `restart=yes/no` và `status=ok/FAILED` — khi chỉ một service restart được, hai
  service có thể đang chạy hai phiên bản khác nhau, xem mục 1.3); smoke/probe fail → `exit 1`.
  Marker `last-deploy.env` chỉ ghi khi mọi bước thành công.
- **Smoke tự động:** chỉ chạy khi lần deploy **có restart pm2** (Next hoặc FastAPI)
  hoặc khi `--force`. Chạy `scripts/deploy/smoke-admin.sh` bọc `timeout`
  (`SMOKE_TIMEOUT_SECONDS`, mặc định 30s), output ghi `.deploy-state/last-smoke.log`.
- **FastAPI probe:** khi FastAPI được restart, script gọi trực tiếp
  `GET ${FASTAPI_HEALTH_URL:-http://127.0.0.1:8000/api/health}` (`curl --max-time 5`)
  và chỉ đạt khi body là `{"status":"ok","service":"narrative-health-dashboard"}`
  (shape riêng của FastAPI; Next `/api/health` trả `{ ok }`). Probe thử lại tối đa
  `FASTAPI_PROBE_ATTEMPTS` lần (mặc định 15 lần, cách 1s; giá trị không phải số nguyên
  ≥ 1 bị thay bằng 15) vì FastAPI vừa restart có thể mất vài giây mới mở port 8000;
  log ghi `try=n/<tổng số lần>` trong `.deploy-state/last-fastapi-probe.log`.
  Hết lượt hoặc body sai → deploy fail (không ghi marker).
  Nếu đặt `FASTAPI_HEALTH_URL` thì phải trỏ thẳng vào FastAPI, không trỏ qua Next/Nginx.
- **Không tự rollback:** khi migration/restart/smoke fail, code và DB giữ nguyên trạng.
  Xử lý thủ công theo mục 1.3.

- **Build an toàn:** build vào `.next-build`, kiểm `BUILD_ID`, đổi `.next` cũ
  sang `.next-prev` rồi mới đưa `.next-build` vào `.next`. Build lỗi thì giữ
  nguyên `.next` cũ và thoát `1`. `.next-prev` giữ bản build trước để rollback.
- **Tự chạy lại sau pull:** nếu fast-forward làm `scripts/deploy.sh` thay đổi,
  script so hash trước/sau và `exec` bản mới ngay (cờ `DEPLOY_REEXEC=1`). Bản mới
  **chạy lại CI gate** cho `TARGET`; không có biến môi trường nào được coi là bằng
  chứng đã kiểm tra CI. Chỉ re-exec **một lần**; nếu script lại đổi sau lần re-exec
  đầu tiên, deploy dừng để chạy lại thủ công.

### 1.3. Rollback (thủ công, có người quyết định)

Deploy script không tự rollback code hay DB. Khi bản mới lỗi sau deploy:

1. Xem log: output deploy, `.deploy-state/last-smoke.log`, `.deploy-state/last-fastapi-probe.log`, `pm2 logs`.
2. **Kiểm tra tương thích schema trước khi đưa code cũ trở lại.** Migration đã chạy có thể đã xóa/đổi cột (ví dụ 0041, 0048) — code cũ có thể không chạy được. Không có bước tự động nào cho việc này.
3. Khôi phục code bằng một commit revert mới trên `main` (đi qua CI gate như mọi deploy khác), không dùng `git reset` trên VPS.
4. Nếu cần phục hồi dữ liệu: dùng backup + `scripts/deploy/restore-drill.sh` theo mục 5; chỉ thao tác trên DB production khi đã có quyết định rõ ràng.
5. Snapshots `ci-gate-last.json`, `last-smoke.log`, `last-fastapi-probe.log`, `force-overrides.log` nằm trong `.deploy-state/` (gitignored).
- **Log lỗi RSS:** `src/lib/catalyst/rss.ts` tôn trọng 429/`Retry-After`;
  `sync.ts` gộp lỗi RSS giống nhau trong 60 phút để log không phình.

### 1.1. Migration 0048 — `admin_audit_log.request_id`

Code audit ghi và lọc theo cột `request_id`. **Migrate trước khi chạy code mới.**
Nếu chạy code trước, route admin ghi audit sẽ lỗi 500 vì thiếu cột.

`scripts/deploy.sh` chạy `scripts/migrate-raw.ts` **mỗi lần deploy**, không dựa
vào hash thư mục `drizzle/migrations`. Hash trong `.deploy-state/last-deploy.env`
không chứng minh SQL đã vào DB: `0048` từng bị bỏ qua vì marker đã ghi hash từ một
lần pull bị dừng trước bước migration. Runner ghi từng file đã áp vào
`_raw_migrations` và bỏ qua file đó ở lần sau, nên chạy lại rất nhanh và vô hại.

Khi `HEAD` khác commit mà lần deploy thành công trước đã ghi (pull trong script,
hoặc pull bằng tay rồi mới chạy script), script luôn build lại và restart cả
`nextjs-dashboard` lẫn `fastapi-backend`. Deploy thủ công hoàn toàn (không dùng
script) thì chạy:

```bash
npx tsx scripts/migrate-raw.ts
```

File `0048` idempotent (`ADD COLUMN IF NOT EXISTS`), chạy lại nhiều lần vẫn an toàn.

Kiểm tra đã áp:

```bash
psql "$DATABASE_URL" -c "select filename from _raw_migrations where filename like '0048%'"
```

Rollback (chỉ sau khi đã rollback code — xoá cột là mất liên kết audit row với log):

```bash
psql "$DATABASE_URL" -f drizzle/rollback/0048_admin_audit_request_id_rollback.sql
```

Rollback chỉ xoá index `admin_audit_log_request_id_idx` và cột `request_id`;
các dòng audit cũ vẫn còn. Chạy lại file này cũng an toàn.

VPS không có `psql` thì chạy cùng câu SQL bằng driver `pg`:

```bash
node --input-type=module -e "import 'dotenv/config'; import {readFileSync} from 'node:fs'; import pg from 'pg'; const p=new pg.Pool({connectionString:process.env.DATABASE_URL}); await p.query(readFileSync('drizzle/rollback/0048_admin_audit_request_id_rollback.sql','utf8')); await p.end();"
```

### 1.2. Một đường migration duy nhất

Chỉ có một đường áp dụng migration: `scripts/migrate-raw.ts` chạy mọi file
`drizzle/migrations/NNNN_*.sql` và ghi vào `_raw_migrations`.

- `npm run db:migrate` = `npx tsx scripts/migrate-raw.ts`.
- Không còn `db:generate` (drizzle-kit); 2 file mồ côi `drizzle/0000*`, `0001*`
  và `drizzle/meta/` đã bị xoá. `drizzle.config.ts` chỉ dùng cho `db:push`/
  `db:studio` (test DB), không dùng để áp migration production.
- Tạo migration mới: viết tay file SQL idempotent trong `drizzle/migrations/`
  theo số kế tiếp; `npm run check:migrations` kiểm dãy số liên tục.

## 2. Smoke test sau deploy

```bash
SMOKE_BASE_URL=http://127.0.0.1:3000 ./scripts/deploy/smoke-admin.sh
```

Script kiểm tra `/api/health`, trang `/admin/login`, và **một POST
same-origin tới `/api/auth/login` không bị CSRF chặn** — đúng lỗi 403
`Cross-site request bị từ chối.` đã gặp khi truy cập bằng IP. Exit code khác 0
thì không coi là deploy thành công.

## 3. Log

- pm2 ghi log tại `~/.pm2/logs/`; bật xoay vòng để VPS không đầy đĩa:

  ```bash
  pm2 install pm2-logrotate
  pm2 set pm2-logrotate:max_size 20M
  pm2 set pm2-logrotate:retain 14
  pm2 set pm2-logrotate:compress true
  pm2 set pm2-logrotate:rotateInterval "0 0 * * *"
  pm2 set pm2-logrotate:workerInterval 30
  ```

  Cấu hình này đã chạy trên VPS (module online, log tự xoay và nén `.gz`).
  Nếu log đã phình to, xoá log cũ bằng `pm2 flush` trước khi bật xoay vòng.

- Các sự kiện vận hành được ghi **một dòng JSON** (xem `src/lib/obs/event-log.ts`),
  ví dụ chặn CSRF:

  ```json
  {"ts":"2026-12-02T03:10:11.000Z","level":"warn","event":"csrf.blocked","method":"POST","path":"/api/auth/login","origin":"http://1.2.3.4:3000","host":"127.0.0.1:3000","forwardedHost":null,"secFetchSite":"cross-site"}
  ```

  Lọc nhanh: `pm2 logs --lines 200 --nostream | grep csrf.blocked`.

### 3.1. Truy vết một thao tác admin bằng `x-request-id`

Mỗi request có một id. Middleware giữ id do client/proxy gửi, hoặc sinh UUID mới,
rồi trả lại ở header `x-request-id`. Cùng một id xuất hiện ở ba chỗ:

| Chỗ | Nội dung |
|---|---|
| Log edge | `admin.mutation.received` — `requestId`, `method`, `path`, `scope` (`admin` hoặc `catalog`) |
| Log route | `admin.audit` — `requestId`, `action`, `entityType`, `entityId`, `actor` |
| Database | `admin_audit_log.request_id` |

Request bị middleware chặn 401 vẫn trả `x-request-id`, nhưng không có log mutation.

**Lấy id.** Mở DevTools → Network → request vừa chạy → xem response header
`x-request-id`. Hoặc vào tab Audit: cột **Request ID** hiện 12 ký tự đầu, rê chuột
lên để thấy id đầy đủ, rồi bấm **Export CSV** nếu cần gửi id cho người khác.

**Lọc log** bằng chính id đó:

```bash
pm2 logs narrative-health --lines 1000 --nostream | grep '<request-id>'
```

Kết quả có hai dòng JSON: `admin.mutation.received` (edge) và `admin.audit` (route).

**Lọc audit row.** Dùng ô tìm kiếm của tab Audit, hoặc gọi API — `q` tìm trong
`action`, `entityType`, `actor` và `requestId`:

```bash
curl -s -b "nhd_session=<token>" "http://127.0.0.1:3000/api/admin/audit-log?q=<request-id>"
```

Hoặc truy vấn thẳng DB:

```bash
psql "$DATABASE_URL" -c "select created_at, actor, action, entity_type, entity_id, detail from admin_audit_log where request_id = '<request-id>'"
```

## 4. CSRF / đăng nhập 403

Middleware tin `Sec-Fetch-Site: same-origin` do trình duyệt gửi, nên truy cập
trực tiếp `http://IP:3000` không cần cấu hình gì. Nếu vẫn 403:

1. Xem dòng `csrf.blocked` ở mục 3: so `origin` với `host`/`forwardedHost`.
2. Nếu đứng sau proxy/tunnel làm mất host công khai, đặt `CSRF_TRUSTED_ORIGINS`
   trong `.env` rồi `npm run build` + `pm2 restart` (middleware đọc env lúc build).
3. Nếu trang login được mở trong iframe của origin khác, trình duyệt khai
   `cross-site` và **bị chặn là đúng** — mở trực tiếp URL của app.

## 5. Backup

```bash
DATABASE_URL=... KEEP_DAYS=7 ./scripts/deploy/backup-db.sh
```

Script dùng `pg_dump --format=custom`, kiểm lại dump bằng `pg_restore --list`,
rồi xoá file cũ hơn `KEEP_DAYS`. Nếu `DATABASE_URL` dùng dạng SQLAlchemy
(`postgresql+asyncpg://`, như FastAPI trên VPS), script tự bỏ hậu tố
`+asyncpg` trước khi gọi `pg_dump`.

Tạo thư mục trước một lần (cần quyền ghi `/var/backups`):

```bash
sudo mkdir -p /var/backups/narrative-health
sudo chown ubuntu:ubuntu /var/backups/narrative-health
```

Cron thực tế trên VPS (2h sáng hằng ngày, user `ubuntu`, log ra file riêng):

```cron
0 2 * * * cd /home/ubuntu/narrative-health-dashboard && set -a && . ./.env && set +a && KEEP_DAYS=7 ./scripts/deploy/backup-db.sh >> /home/ubuntu/nh-backup.log 2>&1
```

Lần chạy đầu (2026-12-17): file `narrative-health-20261217T090633Z.dump`,
854M, mất khoảng 14 phút. Vì dump lớn và VPS còn ~16G trống, giữ 7 ngày
(khoảng 6G); tăng `KEEP_DAYS` chỉ khi đã có backup ngoài VPS hoặc thêm đĩa.

Backup nằm ở `BACKUP_DIR` (mặc định `/var/backups/narrative-health`).
**Chưa cấu hình đẩy ra ngoài VPS:** VPS chưa có `rclone` và chưa có bucket/key.
Khi có bucket, cài `rclone`, cấu hình remote rồi thêm `BACKUP_REMOTE=r2:bucket-name`
vào `.env` — script tự `rclone copy` từng file. Backup cùng máy không cứu được
khi mất VPS. Mỗi quý diễn tập một lần:

```bash
createdb nh_restore_test
pg_restore --no-owner --dbname nh_restore_test /var/backups/narrative-health/<file>.dump
```

Kiểm nhanh backup:

```bash
ls -lh /var/backups/narrative-health
tail -5 ~/nh-backup.log
pg_restore --list /var/backups/narrative-health/<file>.dump | head -3
```

## 6. Việc định kỳ nên xem trong admin

Tab Admin mở đầu trang có panel **Ops status**: lượt scheduler gần nhất, độ
tươi của giá/catalyst/event, số event sắp hết hạn trong 7 ngày, số bản ghi đang
tạm ẩn, và 5 thao tác admin gần nhất. Dữ liệu quá 2 ngày không cập nhật hiện
badge vàng — đó là dấu hiệu crawler/scheduler đã dừng.
