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
migration ở mọi lần deploy. Khi có code mới (pull, hoặc `HEAD` khác lần deploy
trước) script luôn build lại và restart cả hai tiến trình pm2.

- **Build an toàn:** build vào `.next-build`, kiểm `BUILD_ID`, đổi `.next` cũ
  sang `.next-prev` rồi mới đưa `.next-build` vào `.next`. Build lỗi thì giữ
  nguyên `.next` cũ và thoát `1`. `.next-prev` giữ bản build trước để rollback.
- **Tự chạy lại sau pull:** nếu `git pull` làm `scripts/deploy.sh` thay đổi,
  script so hash trước/sau và `exec` bản mới ngay (cờ `DEPLOY_REEXEC=1` chống
  vòng lặp). Không cần chạy lại thủ công.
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
