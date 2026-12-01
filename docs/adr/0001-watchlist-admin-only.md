# ADR-0001: Watchlist admin-only, per-user hoãn lại

- **Trạng thái:** Accepted (quyết định hoãn, không phải từ chối vĩnh viễn)
- **Ngày:** 2026-11-30
- **Phạm vi:** `watchlists`, `/watchlist`, `/api/watchlist*`, session auth

## Bối cảnh

Watchlist hiện là **một bảng dùng chung**: `watchlists` chỉ có `coin_id`, unique trên
`coin_id`, không có `user_id`. Vì vậy scope API "theo session" vẫn sẽ trả cùng một
danh sách cho mọi người — không phải cách ly dữ liệu.

Dữ liệu thực tế tại thời điểm quyết định:

- **4 row** watchlist; lần thêm gần nhất **2026-08-21** (hơn 3 tháng không thay đổi).
- **2 tài khoản `users`**, cả hai là smoke test (`accmgmt_test`, `authflow_probe`),
  được tạo **2026-09-27** — sau toàn bộ 4 row watchlist.
- **2 admin**, trong đó chỉ `cuongtv` đang hoạt động thật.
- Không có người dùng thật nào đăng ký hoặc đăng nhập thường xuyên.

Một kế hoạch per-user đầy đủ đã được phác thảo: thêm `user_id`, backfill owner, đổi
unique `(coin_id)` → `(user_id, coin_id)`, thêm `userId` vào JWT, scope 4 handler,
mở lại UI cho user, kèm migration rollback và test cách ly 2 user. Ước lượng ~0,5–1
ngày công và rủi ro trung bình.

## Quyết định

**Giữ watchlist admin-only.** API, trang `/watchlist` và các nút thêm watchlist tiếp
tục yêu cầu admin session. **Hoãn per-user** cho đến khi có trigger cụ thể bên dưới.

Không triển khai phương án nửa vời:

- Không thêm `user_id` nullable "để dành" — tạo nợ schema mà không mở được tính năng.
- Không tạo tài khoản owner chỉ để làm chỗ chứa 4 row cũ.
- Không thêm watchlist localStorage song song — tạo nguồn dữ liệu thứ hai, không sync,
  không dùng được cho tính năng watch-only movers của dashboard.

## Lý do

1. **Không có người dùng để phục vụ.** 2 tài khoản `users` là test; per-user hiện
   không giải quyết nhu cầu nào đang tồn tại.
2. **Chi phí vượt giá trị.** Migration phải bịa owner cho 4 row, đổi contract session
   (invalid watchlist của session cũ), đổi unique kèm rollback có điều kiện, sửa UI
   và test — đổi lấy 0 người dùng hưởng lợi.
3. **Xung đột mô hình dữ liệu.** Watchlist toàn cục đang nuôi watch-only movers trên
   dashboard. Per-user buộc phải định nghĩa lại dữ liệu đó thuộc về ai, việc này chỉ
   nên làm khi watchlist thực sự trở thành tính năng theo tài khoản.
4. **Admin-only đã đủ an toàn và đã kiểm chứng.** Guard fail-closed, 4 handler trả 401
   khi thiếu admin session, có test cho cả trường hợp admin hợp lệ.

## Hệ quả

- Người dùng thường không có watchlist riêng; nút thêm bị ẩn, `/watchlist` hiển thị
  khối yêu cầu đăng nhập admin.
- Dashboard tiếp tục dùng một danh sách watchlist chung cho watch-only movers.
- Khi mở lại per-user, phải xử lý dứt điểm 4 row cũ: gán cho user của owner nếu owner
  muốn giữ, ngược lại archive rồi xoá.

## Trigger mở lại

Số liệu cho các trigger được ghi tối giản vào `product_events` (login thật/test,
watchlist bị chặn, watchlist được xem) và đọc qua
`GET /api/admin/product-events` (30 ngày gần nhất), để quyết định mở lại dựa
trên dữ liệu thay vì cảm tính.

Mở lại kế hoạch per-user khi đạt **một** trong các điều kiện sau:

1. **Có người dùng thật đầu tiên** (không phải tài khoản test) yêu cầu watchlist riêng
   qua feedback/support, hoặc
2. **Auth bật với ≥5 tài khoản thật đang hoạt động** trong 30 ngày, hoặc có ≥3 người
   dùng đồng thời, hoặc
3. **Watchlist trở thành đầu vào của alert/email theo tài khoản** — lúc đó per-user là
   bắt buộc về mặt sản phẩm, hoặc
4. **Cần đồng bộ watchlist giữa nhiều thiết bị cho người dùng không phải admin** —
   localStorage không đáp ứng được.

Khi mở lại, giữ nguyên thứ tự đã chốt: chọn owner cho dữ liệu cũ → migration có guard
+ backfill + đổi unique → thêm `userId` vào session → scope API theo `user_id` →
mở UI → test cách ly 2 user. Không hạ cấp thành "scope theo session" khi bảng vẫn
chưa có `user_id`.
