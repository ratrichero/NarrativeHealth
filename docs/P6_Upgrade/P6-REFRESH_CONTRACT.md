# P6 — Refresh Contract (as implemented)

- Ngày: 2026-12-26
- Task: **NH-04B — P6 Documentation & Refresh Contract** (docs-only; không đổi logic runtime)
- Code baseline: `HEAD 18de18b` (code giống `d4f80b2`)
- Nguồn bằng chứng: NH-04A — P6 Production Activation Verification (2026-12-26; đọc code + SELECT chỉ đọc trên production + log pm2).
- Mục đích: mô tả **contract đang có** của ba đường refresh liên quan P6, để tài liệu và vận hành không hiểu sai. Tài liệu này **không phê duyệt thay đổi hành vi**; các điểm lệch/nợ kỹ thuật được ghi riêng là việc mở.

## 0. Trạng thái P6 production (chốt 2026-12-26)

| Thành phần | Trạng thái production | Bằng chứng |
| --- | --- | --- |
| P6 downstream pipeline (P6-01 quality, P6-03 snapshot, P6-04 regime, P6-05 warnings, P6-06 summaries) | **ĐANG HOẠT ĐỘNG** | Dữ liệu mới mỗi lượt refresh (6 lượt/ngày); log `P6 snapshot:` / `P6 downstream pipeline:`; DB cập nhật tới 2026-12-26 05:49Z |
| P6-02 native feature engine (`src/lib/p6/feature/*`: `runP6FeatureEngine`, `persistP6Feature`, `readP6Feature`) | **CHƯA KÍCH HOẠT** | Không có caller production (static/dynamic import, require, API, scheduler, backend, scripts); `features.p6_provenance` và `features.p6_quality_metadata` = 0 row |
| P6-02 production feature computation | **ĐANG HOẠT ĐỘNG qua engine legacy** | `runFeatureEngine` (`src/lib/features/engine.ts`) trong `coin-processor.ts`; ghi `features.p6_version_id = 1` (p6-feature-v2), không ghi provenance/quality metadata |

Chi tiết đầy đủ ở báo cáo NH-04A (2026-12-26). **Chưa phê duyệt** nối native engine; **chưa phê duyệt** thêm downstream pipeline vào các route refresh thủ công; **chưa phê duyệt** tối ưu downstream.

## 1. Ba đường refresh — tổng quan

| | `/api/refresh` (full refresh) | `/api/refresh/coin/[id]` (scoped coin) | `/api/refresh/narrative/[id]` (scoped narrative) |
| --- | --- | --- | --- |
| Trách nhiệm | Refresh toàn hệ thống (active coins + narratives) + mọi side-effect | Refresh dữ liệu giá/feature/health cho 1 coin | Refresh dữ liệu giá/feature/health cho các coin thuộc 1 narrative |
| Guard | `runtimeGuardResponse("scheduler")` + `authorizeSchedulerRequest` (`route.ts:154-164`) | `runtimeGuardResponse("write")` + `authorizeSchedulerRequest` (`coin/[id]/route.ts:90-105`) | `runtimeGuardResponse("write")` + `authorizeSchedulerRequest` (`narrative/[id]/route.ts:93-108`) |
| Lock / `jobName` | `claimRefreshSlot(jobName)`, mặc định `manual_refresh`; scheduler truyền `interval_refresh` (`route.ts:175-186`) | `coin_refresh:<coinId>` (`:109`) | `narrative_refresh:<narrativeId>` (`:112`) |
| P6-01 quality | **Có** — batch, không chặn coin (`coin-processor.ts:273`, try/catch) | **Có** — đơn từng kline, awaited (`:382`) | **KHÔNG** |
| P6-02 features | Legacy `runFeatureEngine` + `features.p6_version_id` (`coin-processor.ts:445,483-520`) | Legacy `runFeatureEngine` (`:531`); ghi `features` không có cột P6 (`:543-579`) | Legacy `runFeatureEngine` (`:553`); ghi `features` không có cột P6 (`:572-605`) |
| P6-03 snapshot | **Có** — toàn bộ coin + narrative, đọc `features` của ngày; try/catch non-blocking (`route.ts:588-651`) | **Có** — chỉ coin đó; dynamic import (`:705-758`); `feature_version_id` = legacy `feature_versions.id` (`:745`) | **KHÔNG** |
| P6-04→05→06 downstream | **Có** — `runP6DownstreamPipeline()`, awaited, try/catch non-blocking (`route.ts:656-662`) | **KHÔNG** | **KHÔNG** |
| Caller production | FastAPI scheduler (`interval_refresh`, 6 lượt/ngày) + admin/Telegram (`manual_refresh`) | Không có lượt gọi sau 2026-08-30 (scheduler_logs) | Không có lượt gọi sau 2026-09-02 (scheduler_logs); vẫn có nút Admin gọi route (`src/lib/admin/narratives-api.ts:77`) |

## 2. Contract `/api/refresh` (full)

- **Mục đích:** chạy toàn bộ pipeline refresh dữ liệu và side-effect hệ thống.
- **Thứ tự thực thi (các mốc chính):**
  1. Guard + auth + `claimRefreshSlot` tạo dòng `scheduler_logs` `STARTED`.
  2. Resolve rule version active + active coins.
  3. `resolveActiveP6Version()` (`route.ts:245`).
  4. Fetch CoinGecko; `runCoinProcessingStep` (concurrency 6) với `processSingleCoin`:
     mỗi coin fetch Binance → `evaluateKlineObservationQualityBatch` (try/catch cảnh báo) → ghi `marketPriceDaily` → futures metrics → market cap → `runFeatureEngine` legacy → ghi `features` (kèm `p6_version_id`) → health score → recommendation → narrative health.
  5. `runP3PostRefreshStep` (`route.ts:459`) và `runP5PostRefreshStep` (`:467-477`).
  6. **Ghi `scheduler_logs` `COMPLETED`** (`:518`) — thời điểm này trước các bước P6 dưới đây; `duration` ghi trong log **không gồm** P6 snapshot + downstream.
  7. Morning snapshot (P1C) + global sourceStatus.
  8. **P6-03 snapshot:** đọc `features` có `date = today` → `buildCoinSnapshotInputs` (`refresh/steps/snapshot.ts:36-58`, đặt `feature_version_id: null`) → `runSnapshotGeneration` toàn bộ coin + narrative (`route.ts:607,634`), bọc try/catch (lỗi chỉ log `Error generating P6 snapshots`, không chặn refresh).
  9. **P6-04→05→06:** `runP6DownstreamPipeline()` (`route.ts:656-662`), awaited, try/catch (lỗi chỉ log `P6 downstream pipeline error (non-blocking)`). Pipeline đọc **toàn bộ snapshot `CURRENT`** (`pipeline.ts:292-296`) chứ không chỉ snapshot của ngày.
  10. Square pipeline, alert evaluation, backtest auto-settle, digest, brief, backtest health check (đều non-blocking với lỗi riêng).
  11. Trả response `success: true`; nếu lỗi ngoài các khối try/catch ở trên → set `scheduler_logs` `FAILED` và trả 500.
- **Dữ liệu ghi DB (P6):** `p6_observation_quality` (qua coin-processor), `p6_snapshots`, `p6_regime_states`, `p6_warnings`, `p6_intelligence_summaries`.
- **Partial failure:** lỗi từng coin nằm trong `details.errors`; lỗi P6 snapshot/pipeline chỉ log, response vẫn thành công; `scheduler_logs` đã `COMPLETED` trước P6 nên có thể `COMPLETED` trong khi P6 vẫn đang chạy hoặc lỗi.
- **Điều chỉnh liên quan (chưa sửa, xem NH-04D):** phạm vi downstream hiện xử lý 8.337 snapshot `CURRENT` mỗi lượt và thời gian downstream (~6 phút) không nằm trong `duration` của scheduler log.

## 3. Contract `/api/refresh/coin/[id]` (scoped coin)

- **Mục đích:** refresh dữ liệu và tính lại feature/health cho **một coin**; không phải refresh toàn hệ thống.
- **Thứ tự thực thi:**
  1. Guard + auth; lock `coin_refresh:<coinId>`; tạo `scheduler_logs` `STARTED`.
  2. Lấy feature version legacy active.
  3. Fetch Binance price klines → với mỗi kline: `evaluateKlineObservationQuality` (`:382`, **awaited, không try/catch riêng**; hook throw khi lỗi hạ tầng) → ghi `marketPriceDaily`.
  4. Futures metrics + market cap → `runFeatureEngine` legacy (`:531`) → ghi `features` (`:543-579`, không cột P6) → health score → recommendation/narrative.
  5. **P6-03 snapshot** cho coin đó: `runSnapshotGeneration` (dynamic import `:722`, gọi `:732`), bọc try/catch (lỗi log `P6 snapshot error for <symbol>`). Truyền `feature_version_id = coinFeature.versionId` (`:745`) — đây là id của `feature_versions` (legacy), không phải `p6_feature_versions`. Truyền narrative rỗng (`[]`).
  6. Cập nhật `scheduler_logs` `COMPLETED`; response.
- **Không có:** P6-04/05/06 downstream pipeline; narrative snapshot.
- **Hệ quả dữ liệu (như thiết kế hiện tại):**
  - Quality ghi `p6_observation_quality` (đơn từng kline).
  - `features` không được set `p6_version_id` nếu route tạo row mới; nếu row đã tồn tại từ full refresh thì `onConflictDoUpdate` không xóa `p6_version_id`.
  - `p6_snapshots` được ghi cho coin với `feature_version_id` sai nguồn (xem mục 5 — NH-04C).
  - Regime/warning/summary của coin không được cập nhật cho đến lượt full refresh kế tiếp.
- **Partial failure:** lỗi hạ tầng ở quality hook nổi lên outer catch → `scheduler_logs` `FAILED`; các kline/row trước đó đã ghi vẫn giữ (partial).

## 4. Contract `/api/refresh/narrative/[id]` (scoped narrative)

- **Mục đích:** refresh dữ liệu giá/feature/health cho các coin thuộc **một narrative**.
- **Thứ tự thực thi:**
  1. Guard + auth; lock `narrative_refresh:<narrativeId>`; tạo `scheduler_logs` `STARTED`.
  2. Lấy rule version active + danh sách coin của narrative.
  3. Với mỗi coin: fetch price → ghi `marketPriceDaily` (`:464`, **không có quality hook**) → `runFeatureEngine` legacy (`:553`) → ghi `features` (`:572`, không cột P6) → health score (`:628`) → recommendation.
  4. Cập nhật `scheduler_logs` `COMPLETED`; response.
- **Không có:** bất kỳ bước P6 nào (không P6-01 quality, không P6-02 metadata, không P6-03 snapshot, không P6-04/05/06).
- **Hệ quả dữ liệu:** `marketPriceDaily` và `features`/`healthScores` được refresh; `p6_observation_quality`, `p6_snapshots`, `p6_regime_states`, `p6_warnings`, `p6_intelligence_summaries` không được ghi cho đến lượt full refresh kế tiếp. Row `features` mới không có `p6_version_id` cho tới khi full refresh upsert lại.
- **Partial failure:** lỗi từng coin gom vào `errors[]`, scheduler log vẫn `COMPLETED`; lỗi ngoài phạm vi coin → `FAILED`.

## 5. Điểm lệch đã biết (không sửa trong NH-04B)

| Mã | Vấn đề | Trạng thái |
| --- | --- | --- |
| NH-04C | `refresh/coin/[id]` truyền `feature_version_id = coinFeature.versionId` (legacy `feature_versions.id`) vào cột FK `p6_snapshots.feature_version_id` vốn trỏ `p6_feature_versions.id` (`schema.ts:1421`). Hiện production hai bảng cùng `id = 1` nên FK "lọt", nhưng sai ngữ nghĩa lineage; toàn bộ 8.355 snapshot production có `feature_version_id = NULL`. | Mở — tách task NH-04C (kiểm tra lineage + sửa + test hồi quy) |
| NH-04D | `runP6DownstreamPipeline()` đọc toàn bộ snapshot `CURRENT` (8.337 entity/lượt), ghi nhiều row `p6_regime_states`, chạy ~6 phút; `scheduler_logs` ghi `COMPLETED` trước khi downstream xong nên `duration` không phản ánh đủ. Chưa đủ bằng chứng để kết luận 1,9 triệu row là trùng/sai; chưa được tối ưu. | Mở — tách task NH-04D (audit hiệu năng + tính đúng đắn trước khi thiết kế) |
| — | P6-02 native feature engine chưa kích hoạt | Ghi nhận; chưa có task nối; phải thống nhất kiến trúc/tương thích trước |

## 6. Tham chiếu

- `docs/P6_Upgrade/P6-FINAL_BASELINE_FREEZE_AND_HANDOFF.md` — đã thêm ghi chú trạng thái kích hoạt production (docs-only).
- `docs/P6_Upgrade/P6-02F_DERIVED_FEATURE_FREEZE_AUDIT.md` — đã thêm ghi chú native engine chưa kích hoạt.
- `docs/P6_Upgrade/P6-PERF-03A_MANUAL_VS_SCHEDULED_REFRESH_PATH_DIFFERENTIAL_AND_CONCURRENCY_SAFETY_AUDIT.md` — so sánh `manual_refresh` vs `interval_refresh` (cùng `POST /api/refresh`), **không** bao gồm hai route scoped coin/narrative.
- `docs/adr/0002-refresh-pipeline-single-path.md` — Next.js `/api/refresh` là đường refresh chính; FastAPI chỉ gọi HTTP nội bộ, không fallback Python.
- Báo cáo NH-04A (2026-12-26) — bằng chứng chi tiết, SQL, log, giả thuyết bị loại trừ.
