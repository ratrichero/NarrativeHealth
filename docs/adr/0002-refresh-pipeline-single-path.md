# ADR-0002: Một đường refresh duy nhất — Next.js, bỏ fallback Python

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-17
- **Phạm vi:** `backend/scheduler.py` (`_run_refresh`), `backend/api/refresh.py`,
  `src/app/api/refresh/route.ts`

## Bối cảnh

Có hai pipeline refresh:

1. **Next.js `POST /api/refresh`** — giành lock nguyên tử trong `scheduler_logs`
   (`scheduler_logs_single_started`), chạy đủ side-effect: P3/P5/P6, settlement
   track-record, snapshot, digest, alert, Square.
2. **FastAPI `POST /api/refresh`** — ghi `STARTED` thẳng, không qua lock, không
   chạy các side-effect trên; từng lệch múi giờ khi ghi `health_scores`.

Scheduler FastAPI trước đây fallback sang pipeline Python khi không kết nối được
Next. Khi đó dữ liệu được cập nhật nửa vời nhưng UI/track-record vẫn coi như đã
refresh. Ngoài ra hai bên dùng khoá khác nhau nên có thể chạy chồng.

## Quyết định

**Next.js là nguồn sự thật duy nhất cho pipeline refresh.**

- `backend/scheduler.py` chỉ gọi `http://localhost:3000/api/refresh`. Không còn
  fallback sang `http://localhost:8000/api/refresh`; lỗi kết nối/timeout ghi
  `FAILED` vào `scheduler_logs` và lượt cron sau tự thử lại.
- `backend/api/refresh.py` giữ lại như API nội bộ legacy, không được scheduler
  gọi. Route này không thay thế refresh đầy đủ.
- Mọi side-effect mới phải thêm vào Next pipeline, không thêm vào bản Python.

## Hệ quả

- Next chết tạm thời → ít nhất một lượt cron bị lỡ thay vì ghi dữ liệu nửa vời.
  `GET /api/health` báo scheduler `stalled` nếu kéo dài.
- Không còn nguy cơ hai pipeline chạy song song hoặc lệch múi giờ.
- Khi cần refresh khẩn cấp, gọi Next bằng token scheduler hoặc thao tác admin.

## Trigger xem lại

Chỉ xem lại nếu bỏ hẳn Next pipeline hoặc chuyển toàn bộ side-effect sang Python
kèm lock và test tương đương.
