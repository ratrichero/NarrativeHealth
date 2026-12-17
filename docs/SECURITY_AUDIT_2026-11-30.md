# Audit bảo mật & điểm nghẽn — NarrativeHealth (2026-11-30)

Bản trong repo của báo cáo audit (bản đầy đủ kèm bảng P0/P1/P2 đã vá nằm ở artifact
`01a22a0b-e9bb-72e0-9bd1-a5a7c780f786`). Mục dưới đây chỉ ghi **các phát hiện mới**,
không lặp lại P0/P1/P2 của báo cáo cũ.

Mọi phát hiện đều được tái hiện bằng HTTP/script thật trên một Postgres sạch
(PGlite 16 qua TCP, `pg` client + `next start` production build), rồi DB/server tạm
được xoá sau khi kiểm chứng.

## Lượt rà bổ sung

| Mức độ | Vị trí file:line | Mô tả | Cách tái hiện + kết quả chạy thật | Tác động | Đề xuất vá |
|---|---|---|---|---|---|
| **P1** | `src/lib/market/rate-limit.ts:86` → `src/app/api/auth/login/route.ts:46` | IP dùng cho rate limit lấy thẳng từ header `x-real-ip` (và `cf-connecting-ip`) mà không kiểm tra nguồn. Ai gửi được header này (gọi thẳng cổng 3000, proxy không ghi đè, hoặc `RADAR_TRUST_XFF` bị bật) sẽ đổi IP mỗi request và vô hiệu hoá giới hạn login. | 25 lần login sai, mỗi lần `x-real-ip` khác → **25×401, không có 429**. Cùng 25 lần với `x-real-ip` cố định → **20×401 rồi 5×429**. | Brute-force mật khẩu/username không giới hạn; cũng vô hiệu hoá limit của admin login và các route market. | Chỉ tin IP do proxy ghi (allowlist proxy / `trust proxy` của Next); mặc định bỏ qua `x-real-ip`/`cf-connecting-ip` trừ khi có env `TRUST_PROXY=1`, và luôn rate-limit thêm theo username (đã có) + theo cookie/fingerprint. |
| **P1** | `src/app/api/refresh/route.ts:78` (check) và `:167` (insert STARTED) | Lock refresh là check-then-insert, không atomic và không có unique constraint trên `scheduler_logs`. Hai request đồng thời cùng đọc “không có job STARTED” rồi cùng insert. | 2 `POST /api/refresh` song song cùng token → **cả hai đều qua lock**, DB có 2 dòng `manual_refresh` STARTED cùng `started_at` (`id=1,2`). | Hai pipeline refresh chạy chồng nhau → gọi Square 2 lần, có thể **đăng trùng bài** (đúng loại sự cố báo cáo cũ muốn chặn, nhưng phần race vẫn còn). | Dùng Postgres advisory lock (`pg_try_advisory_lock`) hoặc `INSERT ... ON CONFLICT` vào bảng lock có unique key (vd. `refresh_lock(name)`), hoặc `INSERT` kèm partial unique index trên `scheduler_logs` cho dòng đang STARTED. |
| **P1** | `src/lib/market/alert-outbox.ts:256` | `date_trunc('day', ${new Date(now)})` truyền tham số không có cast. Postgres không chọn được overload `timestamp`/`timestamptz` → lỗi 42725 mỗi lần đếm hạn mức ngày. | `POST /api/market/radar/outbox` → **500**; log server: `code 42725`, `function date_trunc(unknown, unknown) is not unique`, stack `at async Object.countSentToday`. Truy vấn tối thiểu qua `pg`: `select date_trunc('day',$1)` → **42725**; thêm `::timestamptz` → chạy OK. | Toàn bộ outbox alert radar (webhook + Telegram) không gửi được vì drain luôn ném lỗi trước khi gửi — **tính năng chết**, không phải chỉ chậm. | Cast tham số: `date_trunc('day', ${new Date(now)}::timestamptz)`; thêm test chạy `productionDeps().countSentToday` trên DB thật (các test hiện tại dùng deps giả nên không bắt được). |
| **P2** | `src/lib/market/alert-outbox.ts:266`, `src/lib/services/alert-delivery.service.ts:168`, field `src/lib/settings/radar-config.ts:149` | Webhook runtime (`alertWebhookUrl` do admin cấu hình, hoặc `ALERT_WEBHOOK_URL` từ env) gọi `fetch` trần, không qua `safeFetch` như 2 endpoint test. | Đặt `alertWebhookUrl=http://127.0.0.1:3100/api/auth/status` qua `PUT /api/admin/radar/config` (được chấp nhận, không validate scheme/host), chèn 1 dòng outbox rồi gọi `productionDeps().send(...)` → kết quả `{"ok":false,"error":"webhook 405"}` (đã chạm service loopback). Cùng URL đó qua `safeFetch` production → `UnsafeUrlError`. | Admin (hoặc kẻ chiếm được admin) biến server thành proxy vào mạng nội bộ/metadata; đây là đường SSRF còn sót sau khi đã vá LLM runtime. | Dùng `safeFetch` cho cả 2 chỗ gửi webhook; validate `alertWebhookUrl` là http(s) + host công khai ngay khi lưu config (dùng `assertPublicHttpUrl`). |
| **P2** | `src/app/api/watchlist/route.ts:120` (check) và `:135` (insert) | Với danh sách chung (`user_id IS NULL`) route kiểm tra trùng rồi mới insert; unique index `(user_id, coin_id)` không bảo vệ NULL nên hai request song song cùng lọt. | 5 `POST /api/watchlist` song song cùng `coinId=1` → **2×201**, 3×409; DB có **2 dòng** `(coin_id=1, user_id=null)` (id 1 và 2). | Danh sách công khai bị nhân đôi dòng, UI hiển thị trùng, xoá 1 dòng vẫn còn dòng kia. | Thêm partial unique index `ON watchlists (coin_id) WHERE user_id IS NULL` (migration mới) và bắt `23505` trả 409; hoặc dùng `INSERT ... ON CONFLICT DO NOTHING` + kiểm tra số dòng. |
| **P2** | `src/app/api/coins/route.ts:93`, schema `src/db/schema.ts:33` | Không có unique constraint trên `coins.symbol`; route POST không kiểm tra trùng. | Admin `POST /api/coins` hai lần với `{"symbol":"DUPX"}` → **201 cả hai**; DB `DUPX_COUNT=2`, index trên bảng chỉ có `coins_pkey`. `GET /api/coins` trả cả hai. | Catalog có coin trùng symbol → join/health score/tìm kiếm theo symbol trả nhiều dòng, dữ liệu lệch. | Unique index `coins (upper(symbol))` hoặc `(symbol)` + chuẩn hoá uppercase; route trả 409 khi trùng. |
| **P2** | `src/app/api/coins/route.ts` (POST), `src/app/api/narratives/[id]/route.ts:271`, `src/app/api/watchlist/route.ts:140` | Thiếu validate kiểu/độ dài trước khi ghi: tên coin dài hơn `varchar(100)`, `priority` không phải số, `name` không phải string, `narrativeIds` không tồn tại. Toàn bộ rơi vào catch chung. | `POST /api/coins` name 300 ký tự → **500**; `narrativeIds:[999999]` → **500**; `PUT /api/narratives/1 {"name":123}` → **500**; `POST /api/watchlist {"priority":"abc"}` → **500**; `PUT /api/narratives/1 {"isActive":"maybe"}` → **500**. | Client nhận 500 thay vì 400 (khó phân biệt lỗi người dùng với lỗi hệ thống), log nhiễu, và UPDATE narrative có thể ghi giá trị sai kiểu trước khi fail. | Validate tập trung bằng Zod (độ dài theo cột, kiểu số/boolean, mảng id phải tồn tại) → trả 400 kèm field lỗi; thêm `.max()` khớp `varchar`. |
| **P2** | `src/app/api/coins/route.ts:10` (GET) | Endpoint công khai trả **toàn bộ** bảng `coins` không `LIMIT`/phân trang, kèm map narrative của toàn bộ bảng nối. | Nạp 2000 coin rồi `GET /api/coins` → **2005 item, 423.729 B, 60 ms** trong một response. | Payload tăng tuyến tính theo catalog; mobile/chậm tốn băng thông, dễ dùng để làm nghẽn; response không cache được vì `force-dynamic`. | Thêm `?limit/offset` (mặc định 200) hoặc chỉ trả `isActive=true`, và cache ngắn (`revalidate`) cho danh mục ít đổi. |
| **P2** | `src/lib/auth/rate-limit.ts:31` (không có bước xoá), migration `0041_auth_hardening.sql:23` | Bảng `rate_limits` chỉ được ghi/đọc, không có job dọn dù comment migration nói “dọn bộ đếm cũ (>1 ngày)”. | Sau ~50 lượt login thử, `select count(*) from rate_limits` → **78 dòng**, dòng cũ nhất = thời điểm test; grep `delete|cleanup` trong `rate-limit.ts` → không có. | Bảng phình vô hạn theo số cặp IP/username (kể cả username rác) → index lớn dần, chi phí ghi tăng. | Thêm `DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'` chạy theo xác suất (1/100 request) hoặc trong cron refresh. |

### Nghi vấn đã kiểm tra nhưng **chưa xác nhận** (không tính là finding)

| Nghi vấn | Kết quả kiểm tra |
|---|---|
| Route `/api/admin/*` thiếu role check | `POST /api/admin/seed` không phiên → **401** (`Unauthorized — admin session required.`), middleware phủ toàn bộ `/api/admin/*`; role superadmin được kiểm ở `admin/admins` bằng DB. Không tái hiện được lỗ. |
| CSRF | `POST /api/coins` với `Origin: https://evil.example` → **403** `Cross-site request bị từ chối.` Logic hiện tại: `src/lib/http/same-origin.ts` so **hostname** (bỏ scheme/port) với `X-Forwarded-Host`/`Host`/`nextUrl.host`, tôn trọng `Sec-Fetch-Site` (chặn `cross-site`, tin `same-origin` do trình duyệt đặt), chặn `Origin: null`; ngoại lệ khai báo qua `CSRF_TRUSTED_ORIGINS`. Sự cố 403 khi đăng nhập bằng IP và cách xử lý: `docs/OPS_RUNBOOK.md` §4. |
| Prototype pollution qua JSON body | Không route nào spread body vào object cấu hình; các `Object.assign` chỉ nhận `config.configValue` từ DB (do admin/seed ghi có schema). Không tái hiện được. |
| N+1 ở list endpoint | `GET /api/coins` và `/api/narratives` đều 2 query gộp bằng Map/aggregate, không phải N+1. |
| Cache dùng chung cho dữ liệu per-user | Mọi route liên quan đều `force-dynamic`; không có `unstable_cache`/`revalidate` trên dữ liệu người dùng. |
| Upload/file handling | Không có endpoint upload nào trong `src/app/api`. |
| Telegram webhook replay/không auth | Thiếu secret → **401**; so sánh timing-safe. Chưa thấy dedupe theo `update_id` trong `radar/bot.ts`, nhưng endpoint fail-closed và luôn trả 200 nên **chưa tái hiện được tác động** — để mức “chưa xác nhận”. |
| Outbox retry vô hạn | Có cap `RADAR_ALERT_OUTBOX_MAX_ATTEMPTS = 4` + backoff. |

### Việc cần làm sau lượt rà — **đã xử lý**

1. ✅ Vá 3 mục P1 (header IP qua `TRUST_PROXY`, lock refresh, `date_trunc`) — migration `0041`–`0044`.
2. ✅ Partial unique index watchlist công khai + unique `coins.symbol` — `0044_unique_coins_watchlist_public.sql`.
3. ✅ Validate kiểu/độ dài cho các route ghi catalog/watchlist (400 thay vì 500).
4. ✅ `safeFetch` cho webhook runtime + `assertPublicHttpUrl` khi lưu `alertWebhookUrl`.
5. ✅ Dọn `rate_limits` theo xác suất trong `consumeRateLimit`.

## Lượt rà vòng 3 (sau khi vá) — phát hiện mới

Cùng cách tái hiện như trên. Vòng này tập trung vào **hệ quả của chính gói vá**: hai lỗi
P1 dưới đây là do bản vá vòng 2 đưa vào, không có trong code gốc.

| Mức độ | Vị trí file:line | Mô tả | Cách tái hiện + kết quả chạy thật | Tác động | Trạng thái |
|---|---|---|---|---|---|
| **P1** | `src/app/api/refresh/route.ts:80` (acquire) và `:186` (insert log) | “Advisory lock nguyên tử” không có tác dụng vì `db` là **pool**: `pg_try_advisory_lock` gắn theo session và **reentrant** — hai request đồng thời rơi vào cùng một connection thì cả hai đều acquire thành công. | 2 `POST /api/refresh` song song → **cả hai chạy pipeline**, DB có 2 dòng `manual_refresh` STARTED; log server ghi `duplicate key … source_status_unique` ở cùng mili-giây do hai pipeline tranh ghi. Trước khi vá: `pg_locks` advisory = 0 sau khi cả hai xong. | Hai pipeline refresh chồng nhau → gọi Square 2 lần, có thể **đăng trùng bài**; đây đúng là race mà bản vá định chặn. | ✅ Vá: partial unique index `scheduler_logs_single_started` + `INSERT … ON CONFLICT DO NOTHING RETURNING id` trong **một** statement (`claimRefreshSlot`), migration `0045`. Chạy lại: INSERT STARTED thứ hai → `23505:scheduler_logs_single_started`; API khi đang giữ → **409**; nhả → **200**, 0 dòng STARTED sót. |
| **P1** | `src/app/api/refresh/route.ts:214` (early return “No active coins”) | Nhánh catalog rỗng trả 200 nhưng **không đóng dòng `scheduler_logs` STARTED**; `checkRefreshLock` thấy dòng đó nên mọi lượt sau bị 409 tới hết `REFRESH_LOCK_TIMEOUT` (30 phút). | Catalog rỗng: lượt 1 → **200**, lượt 2 ngay sau → **409** `Refresh already in progress` (`jobId` của lượt 1); bật lại coin, refresh vẫn **409**; `pg_locks` advisory = 0 (không có job nào chạy). | Cron refresh bị chặn 30 phút sau mỗi lần DB không có coin active (vd. lúc khởi tạo/sau khi tắt toàn bộ coin) — dữ liệu đứng im mà không có cảnh báo. | ✅ Vá: nhánh rỗng cập nhật dòng log thành `COMPLETED` (recordsProcessed 0) trước khi trả. Chạy lại: 2 lượt rỗng liên tiếp **200/200**, cả hai log COMPLETED, refresh có coin → **200**. |
| **P2** | `src/db/schema.ts:121` (`source_status`) + `drizzle/migrations/0043` | Index `source_status_global_unique` chỉ có trong migration, **không khai báo trong schema**. `drizzle-kit push` (đường setup dev trong README) không tạo → upsert `ON CONFLICT (source) WHERE coin_id IS NULL` lỗi **42P10**. | DB dựng bằng `push`: `pg_indexes` chỉ có pkey/unique/index thường, không có partial index; refresh có coin → **500** `Failed to refresh data`, log `42P10` ×3. Thêm index thủ công → cùng request **200**, `coinsProcessed: 5`. | Mọi môi trường dựng bằng `db:push` (dev, CI, deploy mới) có refresh **chết hoàn toàn** ở bước ghi source_status; lỗi chỉ lộ khi chạy thật. | ✅ Vá: khai báo partial unique index trong `schema.ts` + migration `0045` (dedupe dữ liệu cũ trước khi tạo). |
| **P1** | `src/lib/market/rate-limit.ts:82` (`clientIpFromHeaders` trả `"unknown"`) → `chat/route.ts:50`, `login`, `register`, `admin/login`, `market/movers` | Khi chưa bật `TRUST_PROXY` (mặc định), mọi client dùng chung khoá `unknown`. Hệ quả hai chiều: **bypass** với khoá do client tự chọn, **khoá toàn site** với bucket chung. | Chat: 25 request xoay `fingerprint` → **25×200, 0×429**. Movers: 30 request → 429; client khác (UA khác) **cũng 429**. Login: 20 lần sai username khác nhau → 429; **login admin đúng ngay sau đó cũng 429** (khoá 15 phút). | Chat: đốt quota/LLM không giới hạn. Movers/login: một client bất kỳ khoá radar và **toàn bộ đăng nhập** của site (self-DoS). | ✅ Vá một phần: thêm `trustedClientIp()`; login/register/admin **bỏ bucket IP dùng chung** khi không có IP tin cậy (giữ giới hạn theo username, register thêm bucket theo username), cảnh báo production khi thiếu `TRUST_PROXY`, tài liệu hoá trong `.env.example`. Chạy lại: 20 lần sai username khác nhau → login admin đúng **200**. **Còn lại:** chat/movers vẫn cần `TRUST_PROXY=1` + proxy ghi đè `x-real-ip` — không có IP thì không thể rate limit theo client. |
| **P2** | `src/app/api/coins/route.ts:180`, `narratives/route.ts:85`, `watchlist/route.ts:163` | Catch `23505` đọc `error.code`, nhưng Drizzle bọc lỗi `pg` trong `DrizzleQueryError.cause` → điều kiện không bao giờ đúng. | `POST /api/coins {symbol:"DUPX"}` rồi `{symbol:"dupx"}` → **201** rồi **500** `Failed to create coin`; log: `[cause]: error: duplicate key … coins_symbol_unique`, `code: '23505'` nằm trong `cause`. | Trùng khoá trả 500 (client coi là lỗi hệ thống, retry), không phải 409; cùng lỗi ở narratives/watchlist khi race. | ✅ Vá: helper `isUniqueViolation()` (`src/lib/db/errors.ts`) đi theo chuỗi `cause` + test đơn vị. Chạy lại: **201** rồi **409** `Coin with this symbol already exists`. |
| **P2** (tĩnh) | `src/lib/square/publisher.ts:402` | Fallback publish dùng `exec` với chuỗi nội suy, chỉ escape `"` → `$()`, backtick, `;` vẫn được shell thực thi. Nội dung bài là text sinh tự động từ dữ liệu thị trường/LLM. | Đọc code: `exec(\`node scripts/post-text.mjs ${args.map(a => \`"${a.replace(/"/g,'\\\\"')}"\`)}\`)`; `scripts/post-text.mjs` **không tồn tại** nên fallback hiện fail `NO_POST_TEXT` (chưa khai thác được), nhưng là sink RCE nếu script được thêm lại. | Nếu ai đó thêm lại script (hoặc đường này được bật), text chứa `$(...)`/backtick thực thi lệnh trên server. | ✅ Vá: `execFile("node", ["scripts/post-text.mjs", ...args])` — không qua shell. |

---

## Lượt rà vòng 4 — các bề mặt chưa được soi tới (2026-11-30)

Phương pháp giống vòng 2/3: PGlite 16 qua TCP + `next start` production build, `pg` client thật, DB `narrative_health_test`. Soi backend Python + scheduler, Catalyst/RSS ingestion, chat SSE, middleware/routing, form URL/webhook còn lại, endpoint trả lỗi trên DB rỗng. Không rà lại phần đã vá.

### Tóm tắt

| Mức | Số | Nội dung |
|---|---|---|
| P1 | 3 | Chat IDOR qua POST (ghi cross-session); quota theo sessionId client sinh; `/api/dashboard` 500 trên DB rỗng (`IN ()`) |
| P2 | 3 | RSS SSRF (redirect loopback) + body không giới hạn + entity hỏng crash parse; chat SSE không ngắt khi client disconnect; body không cap ở binance-announcements |
| P3 | 2 | Quota key theo IP chỉ khi `TRUST_PROXY=1`; `chat_sessions` không có dọn rác |
| Kiểm tra sạch | — | Backend Python (auth/subprocess/SQL/SSRF/path join), middleware path bypass (7 biến thể), scheduler job trùng, webhook còn lại (đã chặn vòng 3) |

### Phát hiện & bằng chứng

**P1-1 · Chat IDOR qua POST.** `route.ts` POST không kiểm tra chủ phiên (GET thì có). Tái hiện: victim POST `VICTIM-Q` fp `victim-fp`; attacker POST `ATTACKER-INJECTED-LINE` fp `attacker-fp` cùng sessionId → HTTP 200; GET victim trả history chứa message attacker. Vá: ownership check trước `ensureSession` → attacker POST → 403, history victim chỉ còn `VICTIM-Q`.

**P1-2 · Quota ngày theo sessionId client sinh.** Key `${clientIp}|${sessionId}` → đổi id reset quota. Script `repro-quota.ts`: trước vá xoay 2 session → session mới `ok`; sau vá khoá `ip:${clientIp}` (khi biết IP) → xoay session `hard`. Vá: key = `ip:${clientIp}` khi `clientIp !== "unknown"`, giữ `${ip}|${sessionId}` khi chưa biết IP.

**P1-3 · `/api/dashboard` 500 trên DB rỗng.** `IN (${sql.join([])})` → `IN ()` → Postgres 42601. Tái hiện: DB vừa migrate → 500; sau seed narrative → 200; sau xoá seed → 200. Vá: guard `activeNarrativeIds.length` trước hai truy vấn.

**P2-1 · RSS ingestion.** `fetch` trần + `redirect:"follow"` + `response.text()`; `decodeEntities` dùng `String.fromCodePoint`. Tái hiện: redirect 302 sang 127.0.0.1 được follow → parse 1 item (SSRF); body 20 MB → RSS +108.8 MB; `&#99999999;` → `RangeError`. Vá: `safeFetch` + `readResponseTextCapped(2 MB)` + clamp code point. `binance-announcements.ts` cap body 1 MB. XXE/billion-laughs đã an toàn (regex parser).

**P2-2 · Chat SSE không ngắt khi client disconnect.** Vá: `req.signal` → `AbortController` → `runChatTurnStream(..., signal)` → `chatCompletionStream/chatCompletion` → `postChatCompletion` (`AbortSignal.any`), guard `aborted` ở các vòng lặp/trước persist; `cancel()` gọi `abort()`. Chứng minh: 2 unit test mới trong `llm.test.ts` (abort mid-stream dừng chain; signal đã abort → không gọi provider) + HTTP abort giữa stream → server vẫn health.

**P2-3 · Chat SSE thiếu rate limit theo kết nối.** Ghi nhận còn mở: rate limit hiện 20/phút/IP cho POST, SSE connection không có limiter riêng (P3, phụ thuộc P1-2).

### Kiểm tra bề mặt sạch

- Backend Python + scheduler: `run.py` bind 127.0.0.1; tất cả router có `dependencies=_guarded`; không `subprocess`/`eval`/`pickle`/SQL string build; scheduler `workers=1`, bind loopback. Không phát hiện thêm.
- Middleware path bypass: 7 biến thể → không bypass.
- Webhook URL còn lại: `alertWebhookUrl` đã chặn loopback ở vòng 3.

### Phân loại 8 suite Jest đỏ

Chạy toàn bộ suite trên working tree và trên `git worktree` tại HEAD `6da0866` (symlink node_modules) với cùng env: kết quả y hệt → tất cả 8 suite pre-existing, campaign không gây suite đỏ nào.

| Suite | Test đỏ | Nguyên nhân gốc |
|---|---|---|
| `p3/persistence` | 1 | mock thiếu `onConflictDoUpdate` |
| `catalyst/summarize` | 1 | mock `llm-quota` thiếu `recordCatalystLlmTokens` |
| `p3/membership` | 1 | `db.select is not a function` |
| `p3/canonicalization` | 4 | `Failed query …` (cần Postgres thật) |
| `p3/config-loading` | 1 | `Failed query …` (cần Postgres thật) |
| `p3/oi-source-filter` | 2 | `(intermediate value) is not iterable` |
| `p3/rotation` | 9 | `normalizeRelativeStrength(-0.10)` trả 49.5 thay vì 0 |
| `p3/p3-10e-29-remediation` | 1 | `availabilityState` = AMBIGUOUS thay vì VALID |

→ 0 suite đỏ do campaign.

### Code đã thay đổi (vòng 4)

- `src/lib/net/safe-fetch.ts`: `BodyTooLargeError` + `readResponseTextCapped`.
- `src/lib/catalyst/rss.ts`: `safeFetch` + cap 2 MB + clamp code point.
- `src/lib/catalyst/binance-announcements.ts`: cap body 1 MB.
- `src/app/api/chat/route.ts`: ownership check; `AbortController`; quota key theo IP; truyền signal.
- `src/lib/chat/orchestrator.ts`: `loadHistory` limit+reverse; `runChatTurnStream(..., signal?)`.
- `src/lib/chat/llm.ts`: `signal` option; guard aborted; `AbortSignal.any`.
- `src/app/api/dashboard/route.ts`: guard empty `activeNarrativeIds`.
- `src/lib/chat/__tests__/llm.test.ts`: 2 test abort (pass).

### Kiểm tra đã chạy (vòng 4)

- `npx tsc --noEmit` → 0 lỗi.
- `npm run lint` → 0 error, 15 warning cũ.
- `npm run build` (với DATABASE_URL) → exit 0.
- `jest` touched (rss, binance-announcements, safe-fetch, llm, quota, orchestrator-non-stream) → pass.
- HTTP thật: chat attacker POST → 403; dashboard empty → 200; RSS redirect/body/entity → bị chặn/không crash; abort mid-stream → server health.

### Việc cần làm khi deploy (bổ sung)

1. Chạy migration 0045 (idempotent). — **Đã chạy trên VPS** (migration mới nhất 0048, 2026-12-17).
2. Đặt `TRUST_PROXY=1` sau reverse proxy để quota/rate limit theo IP có hiệu lực. — **Chưa đặt**: VPS đang mở thẳng cổng 3000, không có proxy.
3. DB mới migrate (0 narrative) không còn làm dashboard 500. — Đã có guard.
4. Dọn `chat_sessions`/`chat_messages` định kỳ (chưa có code dọn) — P3, không chặn deploy. — **Còn mở**.
5. Rate limit riêng cho kết nối SSE chat (P3) — **Còn mở**.
