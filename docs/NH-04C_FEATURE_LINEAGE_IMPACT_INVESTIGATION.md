# NH-04C.1 — Feature Lineage Integrity: Read-only Impact Investigation

**Trạng thái:** NH-04C.1 PASS (read-only). NH-04C.2 đã triển khai theo phạm vi được duyệt; xem mục 8 cho kiểm chứng. Không sửa schema, FK, migration hay dữ liệu production.
**Ngày điều tra:** 2026-12-26 (UTC)
**Phạm vi:** `features`, `feature_versions`, `p6_feature_versions`, `p6_snapshots`, `p3_narrative_intelligence` (cột `feature_version_id`), các writer/reader trong `src/` và `scripts/`.
**Nguồn bằng chứng:**
- Code tại HEAD `ef169fa` (nhánh `main`).
- Production PostgreSQL, truy cập read-only qua SSH (`PGOPTIONS='-c default_transaction_read_only=on'`, `statement_timeout=30000`, session `TimeZone = Etc/UTC`).
- Không chạy test, không build, không sửa runtime.

**Giới hạn bằng chứng:**
- Chỉ đọc code trong repo này; không kiểm tra consumer ngoài repo (BI, script vận hành bên ngoài) nếu có.
- Không xác định được lịch sử các bản ghi `p6_snapshots` đã bị ghi đè/xóa trước đây bởi cơ chế supersede (IS-28, xem mục 5.3).
- Kết luận dữ liệu production là ảnh chụp tại thời điểm điều tra (lần refresh gần nhất 05:43Z).

---

## 1. Kết luận điều hành

1. **Có lỗi truyền sai loại ID ở đúng một writer:** `POST /api/refresh/coin/[id]` truyền `coinFeature.versionId` (FK `features.version_id` → `feature_versions.id`, phiên bản legacy) vào `CoinSnapshotInput.feature_version_id` — trường này được ghi vào `p6_snapshots.feature_version_id` (FK → `p6_feature_versions.id`) và vào `provenance.input_features[0].feature_p6_version_id` (`src/app/api/refresh/coin/[id]/route.ts:745`). Đường refresh chính (`/api/refresh`) hardcode `feature_version_id: null` (`src/lib/refresh/steps/snapshot.ts:57`). Đường narrative không ghi P6 snapshot.
2. **Chưa có consumer production nào đọc `p6_snapshots.feature_version_id` hoặc provenance của snapshot để tính toán/lấy feature.** Không có view, trigger hay raw SQL nào tham chiếu cột này. Các API đọc P6 (presentation/historical) không trả về `featureVersionId` hay `provenance` của snapshot. Vì vậy ảnh hưởng hiện tại nằm ở tính toàn vẹn lineage/lưu trữ, không nằm ở kết quả hiển thị hay tính toán P6.
3. **Dữ liệu production hiện tại: 0/8.355 bản ghi `p6_snapshots` có `feature_version_id` khác NULL.** Trong 7.536 snapshot coin, `provenance.input_features[0].feature_p6_version_id` đều là JSON `null`. Không có bản ghi nào đang bị liên kết sai trong DB tại thời điểm điều tra.
4. **Coin refresh chưa có lần nào COMPLETED trong `scheduler_logs`:** cả 14 dòng `coin_refresh:*` đều `FAILED`, lần cuối bắt đầu 2026-08-30 09:30:30Z. Tuy nhiên endpoint vẫn gọi được từ nút Refresh ở trang chi tiết coin (`src/app/coin/[id]/page.tsx:213`) nên rủi ro tiềm ẩn vẫn tồn tại. Ngoài ra, do snapshot được delete/re-insert theo cùng `(entity_type, entity_id, snapshot_type, window_end)` (IS-28), một bản ghi sai nếu từng được tạo trong ngày sẽ bị lượt `/api/refresh` kế tiếp trong cùng ngày ghi đè; do đó "hiện 0 bản ghi sai" **không chứng minh** coin refresh chưa từng ghi bản ghi sai tạm thời.
5. **Hai ID `1` là trùng số ngẫu nhiên, không phải cùng một phiên bản.** `feature_versions.id = 1` là "Initial version - pandas EMA, ROC, ATR calculations" (tạo 2026-07-31); `p6_feature_versions.id = 1` là `p6-feature-v2 / continuous-derivative-v1 / p6-features-v1 / v2-continuous-derivative-2026-09` (tạo 2026-09-01). Vì cả hai bảng đều có `id = 1`, một kiểm tra chỉ dựa vào FK/tồn tại ID sẽ **không phát hiện** việc truyền nhầm ID legacy 1. Đây là ràng buộc quan trọng cho thiết kế NH-04C.2.
6. **Không có bản ghi lịch sử nào cần sửa `feature_version_id` hiện tại.** Nếu sau này Architect duyệt backfill lineage cho snapshot cũ, có thể tái dựng ứng viên từ `provenance.input_features[0].feature_id → features.id` (khớp 7.536/7.536, cùng coin 7.536/7.536): 7.487 bản ghi ứng với `features.p6_version_id = 1`, 49 bản ghi ứng với feature ngày 2026-08-30 có `p6_version_id = NULL` (không xác định được phiên bản P6). Ngoài ra có chênh lệch ngày `feature.date` so với `window_end`: 7.002 bản ghi lệch +1 ngày (534 bản ghi cùng ngày) — cần làm rõ ngữ nghĩa timezone trước khi dùng để backfill. **Không tự động backfill trong NH-04C.**

---

## 2. Schema và FK (đối chiếu code + production)

### 2.1 Bảng phiên bản

**`feature_versions` (legacy)**
- Production: 1 dòng: `id=1, version=1, description="Initial version - pandas EMA, ROC, ATR calculations", is_active=t, created_at=2026-07-31 12:47:20Z`.
- Định nghĩa code: `src/db/schema.ts:148-156`.

**`p6_feature_versions`**
- Production: 1 dòng: `id=1, algorithm_version=p6-feature-v2, parameter_version=continuous-derivative-v1, schema_version=p6-features-v1, config_hash=v2-continuous-derivative-2026-09, is_active=t, created_at=2026-09-01 12:44:32Z, activated_at=2026-09-01 12:44:32Z`.
- Định nghĩa code: `src/db/schema.ts:1372-1393`.

### 2.2 Cột và FK liên quan (production `pg_constraint`)

| Bảng | Cột | Nullable | FK production | Đích |
|---|---|---|---|---|
| `features` | `version_id` | NO | `features_version_id_feature_versions_id_fk` | `feature_versions(id)`, không ON DELETE (NO ACTION) |
| `features` | `p6_version_id` | YES | `features_p6_version_id_fk` | `p6_feature_versions(id) ON DELETE SET NULL` |
| `p6_snapshots` | `feature_version_id` | YES | `p6_snapshots_feature_version_id_fk` | `p6_feature_versions(id) ON DELETE SET NULL` |
| `p3_narrative_intelligence` | `feature_version_id` | YES | `p3_narrative_intelligence_feature_version_id_fkey` | `feature_versions(id) ON DELETE RESTRICT` |

Ghi chú:
- Không có cột nào khác tên `feature_version_id`, `version_id`, `p6_version_id` trong schema `public`.
- `p3_narrative_intelligence.feature_version_id` trùng tên cột với `p6_snapshots.feature_version_id` nhưng trỏ bảng legacy; production có 123 dòng, tất cả giá trị `1`, khớp `feature_versions.id = 1` (`src/db/schema.ts:665`).
- Không có view hoặc trigger nào trên `p6_snapshots`, `features`, `p6_feature_versions`, `feature_versions` (truy vấn `information_schema.views`, `pg_trigger` đều rỗng).
- `features` định nghĩa: `src/db/schema.ts:158-193`; `p6_snapshots`: `src/db/schema.ts:1401-1437`. `p6_snapshots` unique `(entity_type, entity_id, snapshot_type, window_end)` và không có cột `feature_record_id`; feature record nằm trong JSON `provenance.input_features[0].feature_id`.

---

## 3. Toàn bộ nơi ghi `feature_version_id`

### 3.1 Đường ghi vào `p6_snapshots` / provenance

| Vị trí | Hành vi | Đánh giá |
|---|---|---|
| `src/app/api/refresh/route.ts:592-634` → `src/lib/refresh/steps/snapshot.ts:36-58` (`buildCoinSnapshotInputs`) | Đọc `features` của ngày hôm nay (có select `versionId` ở `route.ts:600` nhưng không dùng), ghi cứng `feature_version_id: null` (dòng 57). Comment nêu rõ "references p6_feature_versions, not feature_versions; pass null to avoid FK violation". | Không truyền sai loại ID, nhưng **luôn bỏ trống lineage P6** dù `features.p6_version_id` đã có giá trị; là dạng "ghi NULL để tránh lỗi FK" mà acceptance NH-04C.2 nhắm tới. |
| `src/app/api/refresh/coin/[id]/route.ts:705-757` | Đọc `features.versionId` (legacy, dòng 715) rồi truyền `feature_version_id: coinFeature.versionId` (dòng 745). | **BUG: truyền ID `feature_versions` vào trường FK `p6_feature_versions`.** |
| `src/lib/p6/snapshot/service.ts:81` | `featureVersionId: coinInput.feature_version_id` → `persistCoinSnapshot`. | Trung chuyển nguyên giá trị nhận được, không kiểm tra loại ID. |
| `src/lib/p6/snapshot/coin-snapshot.ts:75` | `feature_version_id: input.feature_version_id` trong output. | Trung chuyển; giá trị cũng vào `provenance.input_features[0].feature_p6_version_id` qua `src/lib/p6/snapshot/provenance.ts:36`. |
| `src/lib/p6/snapshot/persistence.ts:70-138` (dòng 120) | Insert `p6_snapshots.featureVersionId = input.featureVersionId`; trước đó delete bản ghi cùng identity (`:84-102`). | Writer DB duy nhất cho snapshot coin. Lỗi insert bị catch → trả `null`, log `[P6-SNAPSHOT-COIN-INSERT-FAIL]` (`IS-24`). |
| `src/lib/p6/snapshot/persistence.ts:196` | Snapshot narrative luôn `featureVersionId: null`. | Narrative không có khái niệm feature version của coin. |
| `src/app/api/refresh/narrative/[id]/route.ts` | Không import P6, không tạo snapshot. | Không ghi. |
| `src/lib/refresh/steps/snapshot.ts` / toàn repo | Không còn writer nào khác ghi `p6Snapshots` (grep `p6Snapshots` chỉ thấy `persistence.ts` insert/delete). | — |

Luồng giá trị khi chạy coin refresh: `features.version_id` (legacy) → `CoinSnapshotInput.feature_version_id` → (a) `p6_snapshots.feature_version_id` và (b) `p6_snapshots.provenance.input_features[0].feature_p6_version_id`. Như vậy, cùng một ID sai xâm nhập cả cột FK và JSON provenance.

### 3.2 Các cột liên quan khác (không phải `p6_snapshots.feature_version_id`)

- `features.version_id` (legacy): ghi bởi `src/lib/p6/refresh/coin-processor.ts:483-520` (upsert, dòng 503) và các route refresh (`coin/[id]/route.ts:561`, `narrative/[id]/route.ts:590`); dùng `resolveActiveFeatureVersion` / version 1.
- `features.p6_version_id`: ghi bởi `coin-processor.ts` (dùng `p6FeatureVersion.id` resolve ở `refresh/route.ts:245`), `src/lib/p6/feature/persistence.ts:236-330` (native engine, không có caller production), `scripts/backfill-p3-gap.ts`; production hiện 9.102 dòng có giá trị `1`, 1.672 dòng NULL (các ngày 2026-07-31..2026-09-18).
- `p3_narrative_intelligence.feature_version_id`: ghi bởi P3 với version legacy; không thuộc lỗi NH-04C.

---

## 4. Consumer đọc quan hệ này

### 4.1 `p6_snapshots.feature_version_id` và provenance của snapshot

- **Không có reader production nào** trong `src/` đọc `p6Snapshots.featureVersionId`, `feature_p6_version_id`, hay `provenance` của snapshot (grep trên `src/lib/p6/presentation`, `src/lib/p6/historical`, `src/app/api/p6`, `src/components` không có kết quả).
- `presentation/read.ts` chỉ map `health_score`, `confidence`, `regime`, `warnings`, `summary`, `window_end`; DTO không chứa `featureVersionId`, `provenance` hay version tuple của snapshot.
- `historical/engine.ts` dùng `SnapshotRecord` nhưng chỉ đọc health/confidence/window/regime; không dùng `featureVersionId`/`provenance`. Provenance trong historical là provenance so sánh riêng, không phải `p6_snapshots.provenance`.
- Các route `/api/p6/coins/[id]`, `/api/p6/narratives/[id]`, `/api/p6/history/...`, `/api/p6/warnings/...` không select trực tiếp `p6Snapshots`.
- Không có view/trigger/raw SQL trong repo tham chiếu cột này.
- Kết luận: consumer duy nhất của quan hệ này hiện là **lưu trữ/audit dữ liệu**. Nếu tương lai có consumer đọc provenance hoặc join sang `p6_feature_versions`, dữ liệu sai sẽ lan sang đó. Ngoài repo có thể có công cụ đọc DB trực tiếp — chưa kiểm chứng được.

### 4.2 Các reader của hai cột dễ nhầm

- `features.version_id` (legacy): được dùng làm điều kiện lọc trong P3 (`src/lib/p3/preparation.ts:456`, `src/lib/p3/leadership.ts:151`), khóa upsert (`coin-processor.ts:503`, các route refresh), và được select ở route snapshot (`route.ts:600`, coin route `:715`). Chỉ duy nhất coin route dùng giá trị này cho mục đích khác (truyền sang snapshot).
- `features.p6_version_id`: chỉ đọc ở 2 endpoint admin verify (`src/app/api/admin/p6-data-06d-verify/route.ts:88,324`, `p6-data-06d-pre/route.ts:93`); `readP6Feature` (`src/lib/p6/feature/persistence.ts:337`) không có caller production. Đây là nguồn P6 version chính thức của feature record.
- `p6_feature_versions`: đọc ở `version-resolver.ts:57` (resolve active P6 version), `feature/persistence.ts:99`, `scripts/backfill-p3-gap.ts:136`.

---

## 5. Bằng chứng dữ liệu production

Tất cả truy vấn chạy trên bản sao read-only, session UTC.

### 5.1 Trạng thái `p6_snapshots`

| Chỉ số | Giá trị |
|---|---|
| Tổng `p6_snapshots` | 8.355 (7.536 coin + 819 narrative) |
| `feature_version_id` khác NULL | **0** |
| `provenance.input_features[0]` có key `feature_p6_version_id` | 7.536/7.536 coin |
| `provenance.input_features[0].feature_p6_version_id` khác null | **0** (JSON `null`) |
| `provenance.input_features[0].feature_id` khác null | 7.536/7.536 coin |
| Khoảng `created_at` | 2026-08-27 14:13:40Z → 2026-12-26 05:43:33Z |
| Snapshot gần nhất | 2026-12-26: 95 coin + 9 narrative |

Ví dụ provenance coin gần nhất (id 47154, coin 254, window_end 2026-12-26):
```json
{
  "input_features": [{
    "feature_id": 48386,
    "feature_name": "HEALTH",
    "feature_score": 34.31,
    "feature_calculated_at": null,
    "feature_p6_version_id": null
  }],
  "snapshot_version": {
    "algorithm_version": "p6-snapshot-v1",
    "parameter_version": "default-v1",
    "schema_version": "v1",
    "config_hash": "default-v1"
  }
}
```
`feature_id` 48386 khớp `features.id` của coin 254 ngày 2026-12-26 (`version_id=1`, `p6_version_id=1`).

### 5.2 Coin refresh đã tạo bao nhiêu bản ghi có nguy cơ liên kết sai?

- `scheduler_logs` với `job_name LIKE 'coin_refresh:%'`: 14 dòng, **tất cả FAILED**, `min(started_at)=2026-08-02 15:19Z`, `max(started_at)=2026-08-30 09:30:30Z`; không có dòng COMPLETED. (Một số dòng FAILED có `completed_at` 2026-12-01 05:31:39Z — dấu hiệu cập nhật/cleanup sau này, không phải lần chạy mới.)
- Snapshot tạo trước 2026-09-01: 2026-08-27 (9 narrative), 2026-08-28 (9 narrative), 2026-08-30 (49 coin + 9 narrative). Snapshot coin đầu tiên tạo 2026-08-30 12:22Z, sau lần bắt đầu coin_refresh cuối cùng (09:30:30Z).
- **Số bản ghi hiện có với liên kết sai: 0.** Không có bản ghi nào mang ID legacy trong cột FK hoặc provenance.
- **Giới hạn:** coin route gọi `persistCoinSnapshot` theo identity `(coin, COIN_HEALTH, window_end = ngày UTC của calculationTime)`; `persistCoinSnapshot` xóa bản ghi cũ cùng identity trước khi insert (`persistence.ts:84-102`). Lượt `/api/refresh` (hiện 6 lượt/ngày) chạy lại cùng `window_end` sẽ ghi đè bản ghi do coin route tạo trong cùng ngày. Vì vậy dữ liệu hiện tại không thể chứng minh coin route chưa từng ghi bản ghi sai tạm thời; cũng không có log `P6 snapshot error` trong khoảng 2026-12-20..26 (nguồn: NH-04A, không kiểm tra lại toàn bộ log cũ).
- **Rủi ro tiềm ẩn vẫn mở:** `POST /api/refresh/coin/[id]` được gọi từ trang coin (`src/app/coin/[id]/page.tsx:213`, nút Refresh) và từ scheduler token; mỗi lần gọi thành công sẽ ghi `feature_version_id` legacy (=1) vào snapshot coin. Vì `p6_feature_versions.id = 1` tồn tại, FK sẽ chấp nhận và bản ghi bị gán nhãn sai thành `p6-feature-v2`.

### 5.3 Kiểm tra trùng ID

- `feature_versions`: `id=1` = legacy version 1 (pandas EMA/ROC/ATR), tạo 2026-07-31.
- `p6_feature_versions`: `id=1` = `p6-feature-v2` (continuous-derivative-v1, p6-features-v1), tạo 2026-09-01.
- `features`: 10.774 dòng, tất cả `version_id=1`; 9.102 dòng `p6_version_id=1`, 1.672 dòng NULL (ngày 2026-07-31..2026-09-18; từ 2026-09-19 trở đi đầy đủ 95/95 mỗi ngày).
- Hai bảng độc lập, mô tả và version tuple khác nhau. Việc cùng mang số `1` là do mỗi bảng có một dòng đầu tiên, không phải quan hệ phiên bản. Do đó không thể "ánh xạ" legacy id 1 sang P6 id 1 như một quy tắc; chỉ được dùng đúng cột nguồn (`features.p6_version_id` hoặc `p6_feature_versions` đang active).

### 5.4 Khả năng tái dựng lại lineage cho dữ liệu cũ

Truy vấn từ `p6_snapshots.provenance->'input_features'->0->>'feature_id'` join `features.id`:

| Chỉ số | Giá trị |
|---|---|
| Snapshot coin có `feature_id` | 7.536/7.536 |
| Khớp `features.id` | 7.536/7.536 |
| Cùng `coin_id` với `entity_id` của snapshot | 7.536/7.536 |
| Feature khớp có `p6_version_id = 1` | 7.487 |
| Feature khớp có `p6_version_id = NULL` | 49 (tất cả là feature ngày 2026-08-30) |
| `feature.date = window_end::date` | 534 |
| `feature.date = window_end::date + 1` | 7.002 |

Đánh giá:
- **Hiện không có bản ghi nào cần sửa** vì `feature_version_id` và provenance P6 version đều NULL trên toàn bộ 8.355 snapshot.
- Nếu cần backfill lineage cho snapshot coin cũ (ngoài phạm vi NH-04C, phải được duyệt riêng): ứng viên hợp lệ là `features.p6_version_id` của feature record mà provenance trỏ tới. 7.487 bản ghi xác định được (version 1, `p6-feature-v2`); **49 bản ghi ngày 2026-08-30 không xác định được** vì feature record không có `p6_version_id` — giữ nguyên NULL và báo cáo, không suy đoán.
- Chênh lệch ngày +1 của 7.002 bản ghi cần được giải thích trước khi backfill: `features.date` dùng business timezone `Asia/Ho_Chi_Minh` (`getBusinessDate`, `src/lib/utils.ts:193,199`), còn `p6_snapshots.window_end` dùng `setHours(0,0,0,0)` theo timezone server (UTC) trong `generateCoinSnapshot`/`persistCoinSnapshot`. Các lượt refresh sau 17:00Z tạo feature cho ngày nghiệp vụ kế tiếp nhưng snapshot `window_end` vẫn là ngày UTC hiện tại. Đây là quan sát riêng, không nằm trong phạm vi sửa NH-04C.
- Snapshot narrative (819) không có feature record của coin; `input_features` của narrative chứa `feature_id: null`, `feature_p6_version_id: null`; không áp dụng tái dựng lineage.

### 5.5 Các giá trị NULL/không xác định cần báo cáo

- 49 snapshot coin ứng với feature ngày 2026-08-30 có `features.p6_version_id = NULL`: không thể xác định P6 feature version từ dữ liệu.
- 1.672 dòng `features` có `p6_version_id = NULL` (2026-07-31..2026-09-18), không liên quan trực tiếp đến `p6_snapshots.feature_version_id` nhưng giới hạn khả năng tái dựng lineage cho giai đoạn đó.
- 819 snapshot narrative: không có lineage feature coin; `feature_version_id` NULL là đương nhiên.

---

## 6. Thiết kế NH-04C.2 đã duyệt — danh sách file, contract trước/sau, test cases

**Nguyên tắc đã duyệt:** native P6 feature engine chưa kích hoạt, nên coin refresh ghi `p6_snapshots.feature_version_id = null` và `provenance.input_features[0].feature_p6_version_id = null`. Không chuyển đổi legacy ID sang P6 ID, không ánh xạ theo trùng số 1. Không backfill, không sửa schema/FK/dữ liệu, không sửa 3 refresh route còn lại, không đổi legacy engine/P3-P6 downstream.

### 6.1 Contract trước → sau

| Điểm hợp đồng | Trước | Sau |
|---|---|---|
| Kiểu ID phiên bản P6 | `number \| null` dùng chung, dễ nhận nhầm `feature_versions.id` | `P6FeatureVersionId` (branded type) và helper `toP6FeatureVersionId(value: number)` chỉ nhận số nguyên dương; không nhận `number` thường |
| `CoinSnapshotInput` | `feature_version_id: number \| null` | `p6_feature_version_id: P6FeatureVersionId \| null` |
| `CoinSnapshotOutput` | `feature_version_id: number \| null` | `p6_feature_version_id: P6FeatureVersionId \| null` |
| `SnapshotProvenance.input_features[]` | `feature_p6_version_id: number \| null` | `feature_p6_version_id: P6FeatureVersionId \| null` |
| `PersistCoinSnapshotInput` | `featureVersionId: number \| null` | `p6FeatureVersionId: P6FeatureVersionId \| null` (cột DB vẫn là `p6_snapshots.feature_version_id`) |
| `POST /api/refresh/coin/[id]` | Select `features.versionId`, truyền `feature_version_id: coinFeature.versionId` | Không select `versionId` cho snapshot; truyền `p6_feature_version_id: null` (có comment: native P6-02 chưa kích hoạt, không dùng legacy ID) |
| `buildCoinSnapshotInputs` (refresh chính) | `feature_version_id: null` | `p6_feature_version_id: null` (giữ nguyên hành vi NULL, đổi tên trường và comment) |
| Narrative snapshot | `featureVersionId: null` | Giữ `featureVersionId: null` (không áp dụng) |
| Helper cho nguồn P6 hợp lệ | Không có | `toP6FeatureVersionId(n)` dùng khi có nguồn P6 thực tế (native P6-02 trong tương lai); hiện chỉ dùng trong test để chứng minh đường truyền hợp lệ |

Ghi chú thiết kế: vì production có `feature_versions.id = p6_feature_versions.id = 1`, kiểm tra "ID tồn tại" không phân biệt được hai loại. Ranh giới an toàn là kiểu dữ liệu (branded type) + không đọc cột legacy cho trường P6; không thêm truy vấn DB hay abstraction lớn.

### 6.2 Danh sách file thay đổi dự kiến

| File | Thay đổi |
|---|---|
| `src/lib/p6/snapshot/types.ts` | Thêm `P6FeatureVersionId`, `toP6FeatureVersionId`; đổi tên/kiểu các trường P6 version |
| `src/lib/p6/snapshot/index.ts` | Export `P6FeatureVersionId`, `toP6FeatureVersionId` |
| `src/lib/p6/snapshot/coin-snapshot.ts` | Output dùng `p6_feature_version_id` |
| `src/lib/p6/snapshot/provenance.ts` | `feature_p6_version_id` lấy từ `input.p6_feature_version_id` |
| `src/lib/p6/snapshot/service.ts` | Truyền `p6FeatureVersionId: coinInput.p6_feature_version_id` |
| `src/lib/p6/snapshot/persistence.ts` | `PersistCoinSnapshotInput` dùng `p6FeatureVersionId: P6FeatureVersionId \| null`; insert vào cột `featureVersionId` (DB `feature_version_id`) |
| `src/lib/refresh/steps/snapshot.ts` | Đổi thành `p6_feature_version_id: null`, cập nhật comment |
| `src/app/api/refresh/coin/[id]/route.ts` | Bỏ select `versionId` cho snapshot; truyền `p6_feature_version_id: null` |
| `src/lib/p6/snapshot/__tests__/snapshot.test.ts` | Cập nhật fixture sang `p6_feature_version_id` branded; thêm test hồi quy trùng ID 1 |
| `src/lib/p6/snapshot/__tests__/lineage.test.ts` (mới) | Test service → persistence: cả cột `featureVersionId` lẫn provenance `feature_p6_version_id` đều null/đúng nguồn P6 |
| `src/lib/refresh/__tests__/snapshot.test.ts` | Cập nhật expect `p6_feature_version_id: null`; thêm case legacy `versionId = 1` không bị copy |
| `docs/NH-04C_FEATURE_LINEAGE_IMPACT_INVESTIGATION.md` | Ghi lại thiết kế, kết quả triển khai và kiểm chứng |

### 6.3 Test cases cụ thể

1. **Trùng ID 1 (HIGH-02, bắt buộc):** legacy `feature_versions.id = 1` và P6 `p6_feature_versions.id = 1` cùng tồn tại; `buildCoinSnapshotInputs` với feature row `versionId = 1` tạo `p6_feature_version_id = null`; `generateCoinSnapshot` cho ra `p6_feature_version_id = null` và `provenance.input_features[0].feature_p6_version_id = null`; khi đi qua `runSnapshotGeneration`, `persistCoinSnapshot` nhận `p6FeatureVersionId = null` và provenance cũng null.
2. **Legacy ID khác null, không có P6 version tương ứng:** feature row legacy `versionId = 7` (không có trong `p6_feature_versions`) vẫn cho `p6_feature_version_id = null` ở output, provenance và tham số persistence — không chuyển đổi, không ghi 7.
3. **Nguồn P6 hợp lệ (contract hiện hỗ trợ):** `toP6FeatureVersionId(1)` tạo giá trị hợp lệ; `generateCoinSnapshot` truyền nguyên 1 vào output và provenance (không ánh xạ từ legacy); `runSnapshotGeneration` truyền đúng 1 vào cả `p6FeatureVersionId` và provenance. `toP6FeatureVersionId` từ chối 0, số âm, số không nguyên.
4. **Ranh giới kiểu dữ liệu (MEDIUM-03):** test `@ts-expect-error` chứng minh `number` thường (legacy ID 1) không gán được vào `CoinSnapshotInput["p6_feature_version_id"]`; test cũng khẳng định route coin không còn đọc `versionId` để truyền sang snapshot (kiểm chứng bằng test builder + kiểm tra code).
5. **Kiểm tra cả hai phía:** mọi test trùng ID/null kiểm tra đồng thời `p6_snapshots.feature_version_id` (qua `p6FeatureVersionId` truyền vào `persistCoinSnapshot`) và `provenance.input_features[0].feature_p6_version_id`.
6. **Hồi quy hiện có:** cập nhật các test snapshot/refresh snapshot hiện có; không đổi hành vi legacy engine, P3, P4, P5, narrative.

### 6.4 Điều kiện đóng

- Chỉ thay đổi các file trong mục 6.2 (cộng báo cáo).
- `npm run typecheck`, `npm run lint`, test liên quan PASS; CI 6/6 PASS.
- Deploy VPS và smoke test PASS; không có migration/thay đổi dữ liệu production.
- Dữ liệu lịch sử giữ nguyên: không backfill 7.487 bản ghi, không sửa 49 bản ghi không xác định, không xử lý 7.002 bản ghi lệch ngày.

---

## 7. Việc mở / cần Architect quyết định

- Duyệt kết quả triển khai NH-04C.2 sau khi CI/deploy/smoke PASS.
- Có cần task riêng để backfill lineage snapshot cũ không (hiện 0 bản ghi sai; 7.487 ứng viên xác định, 49 không xác định).
- Có cần xử lý riêng chênh lệch `window_end` (UTC) vs `features.date` (Asia/Ho_Chi_Minh) không — tách khỏi NH-04C.
- Xác nhận không có consumer ngoài repo đọc trực tiếp `p6_snapshots.feature_version_id`/`provenance`.

---

## 8. Kết quả triển khai NH-04C.2

**Phạm vi đã sửa (đúng mục 6.2, không sửa ngoài):**
- Contract/kiểu: `src/lib/p6/snapshot/types.ts`, `index.ts`, `coin-snapshot.ts`, `provenance.ts`, `service.ts`, `persistence.ts`.
- Writer: `src/lib/refresh/steps/snapshot.ts` (đổi tên trường, giữ `null`), `src/app/api/refresh/coin/[id]/route.ts` (bỏ select `versionId` cho snapshot; truyền `p6_feature_version_id: null`).
- Test: `src/lib/p6/snapshot/__tests__/snapshot.test.ts`, `src/lib/p6/snapshot/__tests__/lineage.test.ts` (mới), `src/lib/refresh/__tests__/snapshot.test.ts`.
- Không đổi `refresh/route.ts`, `refresh/narrative/[id]/route.ts`, schema/FK/migration, legacy engine, native P6-02, P3/P4/P5/P6 downstream, dữ liệu production.

**Kiểm chứng local:**
- `npm run typecheck`: PASS.
- `npm run lint` (ESLint toàn repo + env-drift): PASS.
- Jest liên quan: 4 suite / 83 test PASS (`snapshot.test.ts`, `lineage.test.ts`, `refresh/__tests__/snapshot.test.ts`, `presentation/__tests__/pipeline.test.ts`).
- Test hồi quy trùng ID: legacy `versionId = 1` (và 7) không được copy vào `p6_feature_version_id`; output, provenance và tham số persistence (`p6FeatureVersionId`) đều `null`; nguồn P6 hợp lệ (`toP6FeatureVersionId(1)`) truyền đúng 1 vào cả hai phía; `number` thường bị từ chối ở tầng kiểu (`@ts-expect-error`).

**CI:** PASS 6/6 — run `51923253189` cho commit `4355c613eed47b535ba9ac157bdc27d81474c716` (TypeScript, ESLint + env-drift/check:env-tracked/check:migrations, Env drift, Python backend, Jest toàn repo, Integration PostgreSQL 15 đều `success`).

**VPS deploy + smoke (`4355c613`):** PASS.
- Deploy chạy `bash scripts/deploy.sh`: fast-forward lên `4355c613`, `all migrations up to date`, build Next.js thành công, `pm2 restart` cả `nextjs-dashboard` và `fastapi-backend`, smoke test PASS (`GET /api/health` 200, `GET /admin/login` 200, `POST /api/auth/login` không bị CSRF chặn → 401), FastAPI probe OK; tổng thời gian 172s.
- Xác minh trên VPS: `HEAD = 4355c613`, working tree sạch, `src/app/api/refresh/coin/[id]/route.ts:747` có `p6_feature_version_id: null` và không còn `coinFeature.versionId`/`versionId: features.versionId` trong đoạn snapshot.
- Production DB sau deploy (read-only): `p6_snapshots` vẫn 8.355 bản ghi; `feature_version_id` khác NULL = 0; provenance `feature_p6_version_id` khác null = 0. Không có migration mới, không thay đổi dữ liệu production.
