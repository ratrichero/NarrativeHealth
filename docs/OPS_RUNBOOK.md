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
  ```

- Các sự kiện vận hành được ghi **một dòng JSON** (xem `src/lib/obs/event-log.ts`),
  ví dụ chặn CSRF:

  ```json
  {"ts":"2026-12-02T03:10:11.000Z","level":"warn","event":"csrf.blocked","method":"POST","path":"/api/auth/login","origin":"http://1.2.3.4:3000","host":"127.0.0.1:3000","forwardedHost":null,"secFetchSite":"cross-site"}
  ```

  Lọc nhanh: `pm2 logs --lines 200 --nostream | grep csrf.blocked`.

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
DATABASE_URL=... KEEP_DAYS=14 ./scripts/deploy/backup-db.sh
```

Cron gợi ý (2h sáng hằng ngày, log ra file riêng):

```cron
0 2 * * * cd /path/to/NarrativeHealth && set -a && . ./.env && set +a && ./scripts/deploy/backup-db.sh >> /var/log/nh-backup.log 2>&1
```

Backup nằm ở `BACKUP_DIR` (mặc định `/var/backups/narrative-health`). Đặt
`BACKUP_REMOTE=r2:bucket-name` nếu có `rclone` để đẩy ra ngoài VPS — backup
cùng máy không cứu được khi mất VPS. Mỗi quý diễn tập một lần:

```bash
createdb nh_restore_test
pg_restore --no-owner --dbname nh_restore_test /var/backups/narrative-health/<file>.dump
```

## 6. Việc định kỳ nên xem trong admin

Tab Admin mở đầu trang có panel **Ops status**: lượt scheduler gần nhất, độ
tươi của giá/catalyst/event, số event sắp hết hạn trong 7 ngày, số bản ghi đang
tạm ẩn, và 5 thao tác admin gần nhất. Dữ liệu quá 2 ngày không cập nhật hiện
badge vàng — đó là dấu hiệu crawler/scheduler đã dừng.
