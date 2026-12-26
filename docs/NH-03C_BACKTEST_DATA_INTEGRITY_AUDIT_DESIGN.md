# NH-03C — Backtest Data Integrity: Audit & Design

- Ngày: 2026-12-26 (cập nhật theo quyết định Architect)
- Trạng thái: **Phase A APPROVED · Phase B APPROVED WITH REDUCED SCOPE · Phase C NOT APPROVED** — đã cập nhật thiết kế, chuyển sang implementation theo phạm vi dưới đây
- Tiền đề: NH-03A (`c94cfe9`) và NH-03B (`bdecbd6`) đã CLOSED, VPS verified.
- Phạm vi audit: các read/write path của backtest Radar (`radar_bias_log` + `radar_bias_outcome`, `/api/admin/radar/backtest`) và backtest/track-record (`top_recommendation_picks`, `backtest_horizon_results`, `/api/admin/backtest/*`, `/api/track-record`).
- Không nằm trong phạm vi: scoring, bias, công thức outcome (`ledger.ts`/`bias-log.ts`), alert, P3–P6, middleware, schema/migration. Không đổi hành vi settlement (bất biến) nếu chưa được duyệt riêng.
- Dữ liệu đối chiếu: PostgreSQL production trên VPS, chỉ đọc (SELECT), lúc `2026-12-26T05:38Z`.

## 0. Cách đọc tài liệu

### 0.1 Quyết định phạm vi đã duyệt (Architect, 2026-12-26)

| Hạng mục | Quyết định |
| --- | --- |
| Phase A — Radar backtest read-path | **APPROVED** |
| Phase B — chuẩn hóa thứ tự + metadata cho health-power, signal-quality, setup-performance, readHorizonStats | **APPROVED WITH REDUCED SCOPE** |
| Phase C — horizon 30/60, backfill, lifecycle settlement | **NOT APPROVED** — chọn Phương án A: chỉ công bố/ghi nhận dữ liệu hiện có |
| F-03 Pearson lọc cặp | Tách task riêng, không làm trong NH-03C |
| F-04 signal-quality fallback giá | Tách task riêng, không làm trong NH-03C |
| Guard sampling trong `buildRadarBacktest` | Tách task riêng; chỉ sửa nếu có test chứng minh lỗi thực tế |
| `src/lib/backtest/settlement.ts` | Loại khỏi Phase B/NH-03C |
| `src/lib/backtest/digest.ts` | Loại khỏi Phase B/NH-03C cho tới khi audit riêng |

- §1 Kết luận audit.
- §2 Phát hiện chi tiết (mã F-01…F-08), kèm dẫn chứng code và dữ liệu production.
- §3 Đối chiếu dữ liệu backtest trên VPS.
- §4 Thiết kế đề xuất NH-03C.
- §5 Phạm vi thực thi đề xuất (chia phase) + file dự kiến.
- §6 Không làm.
- §7 Tiêu chí nghiệm thu thiết kế.
- §8 Câu hỏi mở cần Architect duyệt.
- §9 Phụ lục: SQL audit đã chạy.

## 1. Kết luận audit

1. **Lỗi trọng tâm được xác nhận.** `readRadarBacktest` dùng `ORDER BY l.logged_at LIMIT 60000` (tăng dần, không tie-break). Khi tập eligible vượt 60.000 row, query giữ **60.000 row cũ nhất** và loại **row mới nhất**. Hiện production **chưa chạm trần** (max 15.460 row eligible horizon 1h trong 90 ngày), nhưng với nhịp ~950–1.000 row log/ngày, cửa sổ 90 ngày có thể vượt 60.000 trong khoảng **6–9 tuần** nếu nhịp giữ nguyên. Không được chờ tới lúc đó.
2. **Lỗi thứ hai cùng dòng code:** thiếu tie-break `id`. `logged_at` trùng nhau giữa nhiều symbol/side trong cùng lượt snapshot; thứ tự các row đồng hạng do DB quyết định. `buildRadarBacktest` phụ thuộc thứ tự input (Map + RNG cố định seed), nên `random`/`probBeats` có thể **đổi giữa hai lần gọi trên cùng dữ liệu**. Lỗi này có thể xảy ra **ngay cả khi chưa chạm trần**.
3. **Không có metadata cắt dữ liệu.** Payload radar backtest không có `rowsTotal`, `rowsScanned`, `capped`, cửa sổ `since`/`until`, hay hàng nào bị loại. Truncation diễn ra im lặng.
4. **Các read path backtest khác cũng có trần không thứ tự** (`limit(60000)`, `limit(300000)`, `limit(4000)`, `limit(20000)` không `ORDER BY`), hiện chưa chạm trần nhưng là rủi ro tiềm ẩn cùng loại. Hai lỗi logic độc lập được phát hiện thêm: Pearson bị `null` khi thiếu feature, và fallback giá ở signal-quality cộng dư horizon.
5. **Tính toàn vẹn tập `backtest_horizon_results` chưa đầy đủ:** chỉ có horizon 7 và 14 (92 row, 46 pick, một lần chạy 2026-12-15). **Không có row 30/60** vì settlement chỉ xử lý pick `PENDING`; pick đã `EVALUATED`/`EXPIRED` không bao giờ được chốt horizon dài hơn. 90 pick settled cũ (không có `backtest_horizon_days`) và 3 pick settled horizon 14 không có row horizon. Cần Architect quyết định đây là việc riêng hay thuộc NH-03C.
6. **Không thấy sai lệch nhất quán trên pick hiện tại:** 0 pick settled thiếu outcome; 0 pick `EXPIRED` khác `NO_HIT`; 0 pick `PENDING` có outcome; 0 pick `EVALUATED` thiếu `exit_r`; row horizon của pick trùng horizon khớp outcome/exitR/hitDay 100% (0 mismatch); `market_price_daily` không có trùng `(coin_id, date)`.

## 2. Phát hiện chi tiết

Mức độ: High = sai số liệu/không xác định khi vượt trần hoặc khi dữ liệu có tie; Medium = sai số liệu trong điều kiện dữ liệu cụ thể hoặc rủi ro gần; Low = tài liệu/khó tái hiện.

### F-01 (High) — `ORDER BY logged_at ASC LIMIT 60000` giữ dữ liệu cũ, loại dữ liệu mới

- Vị trí: `src/lib/market/radar-backtest-read.ts`
  - L21: `const MAX_ROWS = 60000;`
  - L70–86: query join `radar_bias_log` + `radar_bias_outcome`, lọc `logged_at >= since AND logged_at <= now`, `horizon`, `win IS NOT NULL`, `close_pct IS NOT NULL`, rồi `ORDER BY l.logged_at` và `LIMIT ${MAX_ROWS}`.
- Hành vi: `ORDER BY logged_at` mặc định tăng dần và `LIMIT` lấy N dòng đầu → khi eligible > 60.000, kết quả là cửa sổ **cũ nhất** 60.000 row. Row mới hơn bị loại hoàn toàn. Backtest rolling 90 ngày sẽ "đứng yên" ở dữ liệu cũ dù job vẫn ghi row mới, và không có cảnh báo.
- Bằng chứng production (2026-12-26): bảng `radar_bias_log` có 23.199 row từ 2026-11-19; eligible 90 ngày theo horizon: 1h 15.460; 4h 15.376; 24h 14.873; 3d 13.608; 7d 10.769 (đều < 60.000). Nhịp gần đây 747–1.021 row/ngày (trung bình ~950). Nếu giữ nguyên, 90 ngày có thể vượt 60.000 trong ~6–9 tuần. Đây là ước tính, không phải cam kết.
- Lưu ý: trần đang áp lên tập **đã join outcome hợp lệ**, không phải toàn bộ `radar_bias_log`. Thiết kế cần ghi rõ basis này.

### F-02 (High) — Thiếu tie-break, kết quả random baseline không ổn định

- Vị trí: `src/lib/market/radar-backtest-read.ts` L80 (`ORDER BY l.logged_at` không có `id`); `src/lib/market/radar-backtest.ts` L140–165.
- `logged_at` không phải unique: unique index là `(symbol, side, logged_at)` (migration 0037), nên một lượt snapshot tạo nhiều row cùng `logged_at` (nhiều symbol × nhiều side). PostgreSQL không đảm bảo thứ tự giữa các row đồng hạng.
- `buildRadarBacktest` dựng `byDay`/`picksPerDay` bằng Map theo thứ tự input (L140–150), rồi RNG `mulberry32(seed)` lấy mẫu theo thứ tự đó (L152–170). Cùng dữ liệu PCM nhưng thứ tự tie khác → thứ tự pool/ngày khác → `random`, `probBeats`, `alphaVsRandomPct` có thể khác dù `seed` cố định.
- Hiện production chưa chạm trần nên mọi row đều được lấy, nhưng thứ tự tie vẫn không được đảm bảo. Lỗi này vi phạm chính comment thiết kế "cùng dữ liệu → cùng kết quả, để trang công khai không nhảy số giữa hai lần tải".
- Không có test read-path/PGlite cho `radar-backtest-read.ts`; test hiện chỉ kiểm `buildRadarBacktest` với input cố định.

### F-03 (Medium) — `health-power`: trần không thứ tự, không cận trên, Pearson mất cặp khi feature null

- Vị trí: `src/app/api/admin/backtest/health-power/route.ts`
  - L66–69: query `health_scores` + `features` lọc `gte(date, since)` (không có `lte(upper)`), `.limit(60000)` **không `ORDER BY`**.
  - L90–95: `market_price_daily` theo `inArray(coinId, coinIds)`, `.limit(300000)` không `ORDER BY` và không lọc khoảng ngày → nếu vượt trần, nạp thiếu nến một cách tùy ý.
  - Comment L51–52 nói "cap the evaluation dates at today - 14d" nhưng code không lọc cận trên `since…today-14d`; row date tương lai (nếu có) không bị loại.
  - L178–190: `corr = (get) => pearson(pairs.map(get).filter(v != null), pairs.map(s => s.fwd[h]))`. Khi một feature null, mảng `xs` ngắn hơn `ys`; `pearson` (`src/lib/backtest/engine.ts` L363–366) trả `null` nếu `xs.length !== ys.length`. Hệ quả: correlation của trend/volume/momentum bị `null` thay vì tính trên các cặp cùng có dữ liệu; health vẫn tính trên tất cả cặp → benchmark so sánh bị mất/không công bằng.
- Hiện production: `health_scores` 365d = 10.774 row; 90d = 8.416 row; `market_price_daily` = 29.387 row. Chưa chạm trần 60.000/300.000.

### F-04 (Medium) — `signal-quality`: trần không thứ tự + fallback giá cộng dư horizon

- Vị trí: `src/app/api/admin/backtest/signal-quality/route.ts`
  - L65–70: `recommendations` + `health_scores`, `gte(date, since)`, `.limit(60000)` không `ORDER BY`, không cận trên.
  - L85–91: `market_price_daily` `.limit(300000)` không `ORDER BY`, không lọc khoảng ngày.
  - L103–113 và L126–137: caller tính `target = r.date + h ngày`; sau đó gọi `closeAt(coinId, target, h)`. Trong `closeAt`, fallback khi thiếu nến đúng ngày `target` lại cộng `(h + k)` ngày vào `target` (L109) → giá fallback nằm ở `r.date + 2h + k` ngày, trong khi tolerance dự định là `target + 1..3` ngày. Ví dụ h=14: fallback ở ngày +29…+31 thay vì +15…+17. Chỉ ảnh hưởng khi thiếu nến đúng ngày target (cuối tuần/data gap), nhưng khi đó forward return bị kéo dài sai và `win`/median lệch.
  - Hiện production: `recommendations` 120d = 8.271 row; 365d = 9.159 row; chưa chạm trần 60.000.

### F-05 (Medium) — `setup-performance` và đọc horizon results có trần không thứ tự

- `src/app/api/admin/backtest/setup-performance/route.ts` L68: `.limit(4000)` không `ORDER BY`; mặc định chỉ lọc `data_date >= from` (mặc định 2026-01-01), không phân trang, không công bố capped.
  - Hiện production: GENUINE + hasSetup (từ 2026-01-01) = 160 pick; tổng pick mọi loại ~213 → chưa chạm trần. Nếu vượt 4.000, tập pick/aggregate bị cắt tùy ý và lệch giữa các lần gọi.
- `src/lib/backtest/track-record-read.ts` L352–365 (`readHorizonStats`): `.limit(20000)` không `ORDER BY`; hiện có 92 row nên chưa ảnh hưởng.
- `src/lib/backtest/settlement.ts` L209 (`pendingRows.limit(5000)`), L240 (`priceRows.limit(200000)`), L464/L483 (status): không `ORDER BY`; price có lọc `gte(minDate)` nhưng không có cận trên. Hiện pending 21, price 29.387; latent.

### F-06 (High cho tính toàn vẹn dataset) — `backtest_horizon_results` thiếu horizon 30/60 và thiếu dữ liệu lịch sử

- Cơ chế: `runBacktestSettlement` chỉ chọn pick `backtest_status = 'PENDING'` (`src/lib/backtest/settlement.ts` L195–209). Khi pick chuyển sang `EVALUATED`/`EXPIRED`, pick không bao giờ được xử lý lại. Trong lần chốt, vòng lặp chỉ ghi `backtest_horizon_results` cho các horizon đã đóng tại thời điểm đó (`for h of BACKTEST_HORIZONS: if (!isHorizonClosed(...)) continue`).
- Auto-settle trong scheduler gọi `runBacktestSettlement({ horizon: DEFAULT_HORIZON })` với `DEFAULT_HORIZON = 14` (`src/app/api/refresh/route.ts` L725; `settlement.ts` L28). Vì vậy pick được chốt ở horizon 14 và không bao giờ có row 30/60 (những horizon này mở sau đó nhưng pick đã hết `PENDING`). Comment migration 0038 ("horizon dài hơn sẽ được ghi ở lần chốt sau") không đúng với thực tế lifecycle hiện tại.
- Bằng chứng VPS:
  - `backtest_horizon_results`: 92 row / 46 pick; chỉ `horizon_days` 7 (46) và 14 (46); 0 row cho 30 và 60. Tất cả 92 row có `evaluated_at = 2026-12-15T14:20:13.905Z`, `run_id` 1 lần chạy.
  - Pick settled horizon 14: 41 EVALUATED + 8 EXPIRED = 49 pick; 46 có row horizon 7/14, 3 pick không có row nào (id 154, 155, 156; data_date 2026-11-10; evaluated_at 2026-11-24, trước thời điểm có dữ liệu horizon). 0 pick có row 30/60.
  - 90 pick settled cũ (80 EVALUATED + 10 EXPIRED, data_date 2026-09-30…2026-11-06) có `backtest_horizon_days = NULL`, `backtest_evaluated_at = NULL`, không có row horizon nào.
  - Không có mismatch giữa row horizon và pick khi cùng horizon: 0.
  - Các bất biến khác ổn: 0 settled thiếu outcome; 0 `EXPIRED` khác `NO_HIT`; 0 `PENDING` có outcome; 0 `EVALUATED` thiếu `exit_r`.
- Hệ quả: mục tiêu "so sánh thắng ở 7d hay chỉ ở 60d" (`/api/track-record`, `horizons`) hiện chỉ có 7d/14d trên 46 pick; horizon 30/60 trống. Không được tự ý backfill/recompute trong NH-03C nếu chưa duyệt vì đụng cam kết "kết quả đã chốt là bất biến".

### F-07 (Low/Info) — Các đặc điểm population/cấu trúc cần ghi trong tài liệu backtest

- `readRadarBacktest` chỉ nhận row có outcome hợp lệ (`win IS NOT NULL AND close_pct IS NOT NULL`), nên neutral (`win = null`) bị loại khỏi backtest definition (đúng với "directional"). Trên VPS, horizon 1h có 23.158 outcome, trong đó 7.694 neutral (chiếm gần hết `null_win`), 13 `close_pct` null; không có row non-neutral có close mà win null bất thường.
- Mỗi row `(symbol, side)` là một snapshot quan sát; cùng symbol có thể xuất hiện ở nhiều side trong cùng thời điểm; snapshot lặp lại theo thời gian (pseudo-replication đã ghi nhận ở NH-03B). Backtest không phải mẫu độc lập thống kê; không Wilson CI cho claim chính; không claim lợi nhuận giao dịch.
- `buildRadarBacktest` dùng ngày UTC (`loggedAt.toISOString().slice(0, 10)`) để gom ngày, trong khi business date của hệ thống dùng ICT (`getBusinessDate`). Cần ghi rõ hoặc chốt lại nếu muốn đổi (đổi sẽ làm số liệu khác).
- `buildRadarBacktest` L158–165: lấy mẫu random không hoàn lại bằng Set + `guard < pool.length * 10`; nếu count gần bằng pool, guard có thể hết trước khi đủ `wanted` → tổng random của ngày bị thiếu mẫu (bias nhỏ, hiếm). Đề xuất kiểm tra và ghi rõ khi tinh chỉnh.
- `radar-backtest` chưa có UI admin, chỉ có API `GET /api/admin/radar/backtest` (chặn admin qua middleware AUTH-01).

### F-08 (Low/Info) — Điểm tốt đã có thể tái sử dụng

- `readTrackRecord` (`src/lib/backtest/track-record-read.ts` L544–551) đã theo mẫu đúng: `orderBy(desc(dataDate), desc(id))`, `limit(MAX_ROWS=20000)`, và công bố `meta.window { capped, rowsRead, limit, oldestIncluded }`. NH-03C nên áp dụng cùng convention cho backtest read paths.
- `readHorizonStats` lọc đúng population `GENUINE + hasSetup + non-crypto`; aggregation giữ nguyên.
- `radar_bias_outcome` unique `(log_id, horizon)` giúp outcome idempotent.

## 3. Đối chiếu dữ liệu backtest trên VPS

Thời điểm: 2026-12-26T05:38Z (UTC). Chỉ SELECT.

| Kiểm tra | Kết quả |
| --- | --- |
| `radar_bias_log` tổng / khoảng thời gian | 23.199 row; 2026-11-19T09:23Z → 2026-12-26T05:27Z |
| Nhịp log gần đây | 747–1.021 row/ngày (7 ngày gần nhất), ~950/ngày |
| Eligible radar backtest 90d theo horizon (1h/4h/24h/3d/7d) | 15.460 / 15.376 / 14.873 / 13.608 / 10.769 |
| Trần `MAX_ROWS = 60.000` | Chưa chạm; còn 44.540 row ở horizon lớn nhất (1h) |
| Tie `logged_at` | Nhiều row/lượt snapshot (nhiều symbol × side); index unique là `(symbol, side, logged_at)`, không có `id` trong `ORDER BY` |
| `top_recommendation_picks` theo status | EVALUATED 121; EXPIRED 18; PENDING 21; SKIPPED 53 |
| Pick public GENUINE+hasSetup (từ 2026-01-01) | 160; data_date 2026-09-30 → 2026-12-25 |
| Bất biến status/outcome | 0 settled thiếu outcome; 0 EXPIRED ≠ NO_HIT; 0 PENDING có outcome; 0 EVALUATED thiếu exit_r |
| `backtest_horizon_days` | 49 pick settled h=14; 90 pick settled h=NULL (legacy, 2026-09-30…2026-11-06, evaluated_at NULL) |
| `backtest_horizon_results` | 92 row / 46 pick; 7d: 46, 14d: 46, 30d: 0, 60d: 0; một run 2026-12-15 |
| Pick settled h=14 thiếu row horizon | 3 pick (id 154–156, data_date 2026-11-10, evaluated 2026-11-24) |
| Mismatch row horizon vs pick cùng horizon | 0 |
| Pick PENDING | 21; data_date 2026-12-15 → 2026-12-25; 0 quá 60 ngày |
| `health_scores` 365d / 90d | 10.774 / 8.416 row (< 60.000) |
| `recommendations` 365d / 120d | 9.159 / 8.271 row (< 60.000) |
| `market_price_daily` | 29.387 row; 2026-01-12 → 2026-12-26; 0 trùng `(coin_id, date)` (< 300.000) |

Kết luận dữ liệu: lỗi F-01/F-02 chưa gây sai số production ở thời điểm audit, nhưng là rủi ro có thời hạn rõ ràng. Lỗi F-06 đã thể hiện ngay trên dữ liệu thật (horizon 30/60 trống; 90 pick legacy + 3 pick h14 thiếu row horizon).

## 4. Thiết kế đề xuất NH-03C

### 4.1 Nguyên tắc

1. **Chỉ đọc, không đổi công thức.** Không sửa scoring, bias, outcome formula, settlement immutability, schema/migration, alert, P3–P6, middleware, NH-03A/03B.
2. **Không cắt dữ liệu im lặng.** Mọi query có `LIMIT` phải có `ORDER BY` xác định, và payload phải công bố cửa sổ + số row đã quét/tổng + cờ `capped`.
3. **Mới nhất trước (newest-first) theo khóa ổn định.** Dùng `(logged_at DESC, id DESC)` cho `radar_bias_log`; các bảng khác dùng khóa ổn định tương ứng (ví dụ `(date DESC, coin_id ASC)`, `(data_date DESC, id DESC)`).
4. **Kết quả tất định.** Cùng dữ liệu → cùng payload, kể cả `random` baseline; không phụ thuộc thứ tự row đồng hạng do DB trả về.
5. **Cùng một định nghĩa population** trong một payload: `rowsTotal` dùng đúng bộ lọc như `selected` (ví dụ radar backtest: đã join outcome hợp lệ ở horizon đang xét); ghi rõ basis.

### 4.2 Quy ước `window` dùng chung cho backtest payload

```ts
interface BacktestWindowMeta {
  since: string;            // ISO UTC
  until: string;            // ISO UTC
  basis: "newest-first (logged_at DESC, id DESC)" | string;
  limit: number;            // trần row
  rowsTotal: number;        // tổng row khớp bộ lọc trong cửa sổ (trước LIMIT)
  rowsScanned: number;      // số row thực sự dùng
  capped: boolean;          // rowsTotal > rowsScanned
  oldestSelected: string | null; // khóa thời gian cũ nhất trong tập đã chọn
  newestSelected: string | null;
}
```

- Không thêm endpoint mới. Chỉ thêm field (additive) vào payload hiện có.
- Field cũ giữ nguyên ý nghĩa; nếu giá trị có thể đổi do sửa thứ tự, bump `version` (ví dụ `radar-backtest-v2`) và ghi rõ trong docs/UI (nếu có UI).

### 4.3 Phase A — Radar backtest read-path (`/api/admin/radar/backtest`) — APPROVED

Mục tiêu: giữ **row mới nhất** khi chạm trần, xác định thứ tự tie, công bố cắt dữ liệu. Giữ nguyên `MAX_ROWS = 60.000` (không nâng trần).

SQL đề xuất (một selected set dùng chung, không lặp bộ lọc):

```sql
WITH eligible AS (
  SELECT l.id, l.symbol, l.side, l.bias, l.score, l.entry_quality, l.logged_at,
         o.close_pct, o.win
  FROM radar_bias_log l
  JOIN radar_bias_outcome o ON o.log_id = l.id
  WHERE l.logged_at >= :since
    AND l.logged_at <= :until
    AND o.horizon = :horizon
    AND o.win IS NOT NULL
    AND o.close_pct IS NOT NULL
),
totals AS (
  SELECT count(*)::bigint AS rows_total FROM eligible
),
selected AS (
  SELECT e.*
  FROM eligible e
  ORDER BY e.logged_at DESC, e.id DESC
  LIMIT :max_rows
)
SELECT s.id, s.symbol, s.side, s.bias, s.score, s.entry_quality, s.logged_at,
       s.close_pct, s.win,
       (SELECT rows_total FROM totals)::bigint AS rows_total,
       count(*) OVER ()::bigint AS rows_scanned
FROM selected s
ORDER BY s.logged_at ASC, s.id ASC;
-- capped = rows_total > rows_scanned (rows_scanned = 0 → capped = false)
```

- `MAX_ROWS` giữ 60.000 (đã chốt). Thêm option test-only `maxRows` (tương tự NH-03A/03B) để PGlite test nhánh cắt; **không** expose thành query param API.
- `rowsScanned` lấy từ chính query (hoặc đếm lại selected) để không lệch.
- `window = { since, until, basis: "newest-first (logged_at DESC, id DESC)", limit: MAX_ROWS, rowsTotal, rowsScanned, capped, oldestSelected, newestSelected }`.
- Thứ tự trả về `(logged_at ASC, id ASC)` để build deterministic.
- **Sắp xếp bắt buộc trong `buildRadarBacktest`:** thêm `loggedAtMs`/`logId` (optional) vào `RadarBacktestObservation`; lọc `valid` xong thì sort theo khóa đầy đủ `(day, loggedAtMs, logId)` trước khi dựng `byDay`/`picksPerDay` và chạy RNG. Với observation test cũ không có khóa, dùng tie-break ổn định phụ (symbol, bias, actionable, edgePct) để cùng multiset luôn cho cùng kết quả. Chỉ thêm `ORDER BY` ở SQL mà không sort trong build là **chưa đủ**.
- **Versioning v1/v2:** bump `RADAR_BACKTEST_VERSION` lên `radar-backtest-v2`. Thay đổi: (a) chọn tập mới nhất theo `(logged_at DESC, id DESC)` khi chạm trần; (b) thứ tự build xác định theo `(day, logged_at, id)`; (c) thêm `window` metadata. `random`/`probBeats`/`alphaVsRandomPct` có thể thay đổi **một lần** so với v1 do thứ tự pool thay đổi. Không được so sánh trực tiếp số liệu v1 và v2 như cùng một phép đo; khi báo cáo phải nêu version. Strategy/basket không đổi cho cùng tập dữ liệu đầy đủ (khi v1 chưa bị cắt); nếu v1 từng bị cắt thì v1/v2 khác population, càng không so sánh trực tiếp. `window` là additive, không phá client cũ; client nên đọc `version` và `window.capped`.
- **Test bắt buộc:**
  - PGlite `src/lib/market/__tests__/radar-backtest-read-postgres.test.ts`:
    - cap nhỏ (`maxRows=3`), nhiều row mới/cũ và tie `logged_at`; khẳng định giữ **row mới nhất**, tie theo `id DESC`, trả về theo `(logged_at ASC, id ASC)`, `rowsTotal/rowsScanned/capped` đúng, `window.oldestSelected/newestSelected` đúng.
    - dữ liệu dưới trần: `capped=false`, trả đủ; lọc đúng `horizon`, loại `win null`/`close_pct null`; cửa sổ `since…until` loại row ngoài.
    - hai lần gọi liên tiếp cùng dữ liệu → payload bằng nhau (kể cả `random`).
  - Unit `src/lib/market/__tests__/radar-backtest.test.ts`: cùng một multiset observation nhưng thứ tự input khác nhau (có `loggedAtMs`/`logId`) → kết quả giống nhau hoàn toàn, kể cả `random`; kiểm `version = radar-backtest-v2`. Không thêm test/sửa guard sampling trong NH-03C.

### 4.4 Phase B (thu hẹp) — Chuẩn hóa thứ tự + metadata — APPROVED WITH REDUCED SCOPE

Chỉ làm **nhóm 1: chuẩn hóa thứ tự ổn định và công bố giới hạn/truncation**. Không đổi công thức aggregate, không đổi định nghĩa population, không sửa bug tính toán, không đổi cutoff nghiệp vụ, không thêm UI. `rowsTotal` phải đếm đúng population của query trước `LIMIT` (cùng điều kiện lọc với query chính); `rowsScanned` = số row thực sự đọc.

- **health-power** (`src/app/api/admin/backtest/health-power/route.ts`) — APPROVED:
  - Query `health_scores LEFT JOIN features`: thêm `ORDER BY date DESC, coin_id ASC`, giữ `LIMIT 60000`. **Không** thêm cutoff `today - 14d` và không thêm cận trên ngày trong NH-03C (cần xác minh semantics nghiệp vụ trước; giữ nguyên hành vi hiện tại).
  - Query `market_price_daily`: thêm `ORDER BY coin_id ASC, date ASC`, giữ `LIMIT 300000`, giữ nguyên tập `inArray(coinId, coinIds)` (không thêm cận ngày trong phase này).
  - Thêm field additive `limits` vào `data`: `limits.scores { limit, rowsTotal, rowsScanned, capped, basis: "date DESC, coin_id ASC" }`; `limits.prices { limit, rowsTotal, rowsScanned, capped, basis: "coin_id ASC, date ASC" }`. `rowsTotal` lấy bằng `count(*) OVER ()` trên đúng query trước LIMIT (hoặc count query tương đương cùng điều kiện).
  - Không sửa Pearson (F-03) — tách task riêng.
- **signal-quality** (`src/app/api/admin/backtest/signal-quality/route.ts`) — APPROVED:
  - Query `recommendations INNER JOIN health_scores`: thêm `ORDER BY recommendations.date DESC, recommendations.coin_id ASC`, giữ `LIMIT 60000`, giữ nguyên điều kiện `gte(date, since)` (không thêm cận trên).
  - Query `market_price_daily`: thêm `ORDER BY coin_id ASC, date ASC`, giữ `LIMIT 300000`, giữ nguyên tập `inArray(coinId, coinIds)`.
  - Thêm `limits.rows { limit, rowsTotal, rowsScanned, capped, basis: "date DESC, coin_id ASC" }` và `limits.prices { limit, rowsTotal, rowsScanned, capped, basis: "coin_id ASC, date ASC" }`.
  - Không sửa fallback `closeAt` (F-04) — tách task riêng.
- **setup-performance** (`src/app/api/admin/backtest/setup-performance/route.ts`) — APPROVED:
  - `ORDER BY data_date DESC, id DESC`, giữ `LIMIT 4000`; thêm `window { from: cutoff, limit: 4000, rowsTotal, rowsScanned, capped, basis: "data_date DESC, id DESC" }`. Population đếm `rowsTotal` = các row `top_recommendation_picks` có `data_date >= cutoff` (trước filter `includeAll`/GENUINE+hasSetup ở JS); `rowsScanned` = số row đọc được; giữ nguyên `totalPicks`/`eligible` như hiện tại.
- **readHorizonStats** (`src/lib/backtest/track-record-read.ts`) — APPROVED:
  - Thêm `ORDER BY horizon_days ASC, pick_id ASC`, giữ `LIMIT 20000`; giữ nguyên filter GENUINE+hasSetup+non-crypto và `summarizeHorizons`.
  - Công bố metadata ở payload additive: `horizonsWindow { limit: 20000, rowsTotal, rowsScanned, capped, basis: "horizon_days ASC, pick_id ASC" }` (giữ nguyên `horizons` array; không đổi `readTrackRecord` window hiện có). `rowsTotal` đếm đúng population horizon rows sau các join/filter trước LIMIT.

**Tách task riêng, không làm trong NH-03C:**

| Vấn đề | Lý do tách |
| --- | --- |
| F-03 Pearson lọc cặp feature/fwd return | Bug tính toán độc lập, làm thay đổi kết quả correlation; cần thiết kế + test riêng. |
| F-04 signal-quality fallback giá | Bug có thể làm thay đổi kết quả historical; cần thiết kế + test riêng. |
| Guard sampling trong `buildRadarBacktest` | Cần test riêng chứng minh lỗi thực tế trước; không sửa trong NH-03C. |
| `src/lib/backtest/settlement.ts` | Không còn là read-path thuần túy; ORDER BY/cận ngày/truncation có thể làm đổi pick được xử lý hoặc kết quả settlement. Loại khỏi NH-03C. |
| `src/lib/backtest/digest.ts` | Chưa audit xác nhận cùng phạm vi/tiêu chí test; loại khỏi NH-03C. |

### 4.5 Tính toàn vẹn `backtest_horizon_results` — Phase C NOT APPROVED (chọn Phương án A)

- **Quyết định:** chỉ công bố và ghi nhận dữ liệu hiện có trong tài liệu (và `docs/Upgrade.md` khi implement): horizon hiện có là 7d/14d trên 46 pick (92 row, một lần chạy 2026-12-15).
- **Không** suy diễn horizon 30d/60d trống là kết quả bằng 0; UI/API hiện chỉ liệt kê horizon có row, giữ nguyên.
- **Không** backfill 90 pick legacy hoặc 3 pick h14 thiếu row; **không** sửa lifecycle settlement để ghi horizon dài hơn.
- Backfill (Phương án B) và sửa lifecycle (Phương án C) là hai thay đổi write-path khác nhau, cần thiết kế, kiểm chứng và duyệt riêng. Không thực hiện trong NH-03C.

## 5. Phạm vi thực thi đã duyệt

### Phase A — APPROVED

| File | Thay đổi |
| --- | --- |
| `src/lib/market/radar-backtest-read.ts` | CTE `eligible`/`totals`/`selected`; chọn `ORDER BY logged_at DESC, id DESC LIMIT 60000`; trả theo `(logged_at ASC, id ASC)`; thêm `window { since, until, basis, limit, rowsTotal, rowsScanned, capped, oldestSelected, newestSelected }`; option test-only `maxRows` (không expose API). |
| `src/lib/market/radar-backtest.ts` | Sort input xác định theo `(day, loggedAtMs, logId)` trước khi dựng pool/RNG; bump `RADAR_BACKTEST_VERSION = "radar-backtest-v2"`; giữ công thức hiện có. |
| `src/lib/market/__tests__/radar-backtest-read-postgres.test.ts` (mới) | PGlite: cap giữ row mới nhất, tie theo id, thứ tự trả về, metadata `window`, dữ liệu ngoài cửa sổ, outcome không hợp lệ, tất định hai lần gọi. |
| `src/lib/market/__tests__/radar-backtest.test.ts` | Unit test: cùng multiset observation, thứ tự input khác nhau → cùng kết quả (kể cả `random`); kiểm `version` v2. |
| `src/app/api/admin/radar/backtest/route.ts` | Không đổi logic; chỉ kiểm tra payload trả `window`/`version` (thêm test route + middleware nếu cần). |

### Phase B — APPROVED WITH REDUCED SCOPE

| File | Thay đổi |
| --- | --- |
| `src/app/api/admin/backtest/health-power/route.ts` | `ORDER BY` ổn định cho 2 query; thêm `limits.scores`/`limits.prices` metadata; không đổi cutoff/population/correlation. |
| `src/app/api/admin/backtest/signal-quality/route.ts` | `ORDER BY` ổn định cho 2 query; thêm `limits.rows`/`limits.prices` metadata; không đổi cutoff/population/fallback giá. |
| `src/app/api/admin/backtest/setup-performance/route.ts` | `ORDER BY data_date DESC, id DESC`; thêm `window` metadata; giữ `LIMIT 4000` và filter hiện có. |
| `src/lib/backtest/track-record-read.ts` | `readHorizonStats` `ORDER BY horizon_days ASC, pick_id ASC`; thêm `horizonsWindow` metadata; không đổi `readTrackRecord` window/logic. |
| Tests tương ứng | Test ordering/metadata/capped cho các read-path Phase B; test tất định ở read-path Radar (Phase A) và `buildRadarBacktest`. |
| `docs/Upgrade.md` | Ghi version `radar-backtest-v2`, thay đổi random baseline v1/v2, metadata mới, và giới hạn horizon 7d/14d hiện có (Phương án A). |

**Không có trong Phase B:** `src/lib/backtest/settlement.ts`, `src/lib/backtest/digest.ts`, sửa Pearson, sửa fallback giá, sửa guard sampling, thêm UI.

### Phase C — NOT APPROVED

- Không backfill `backtest_horizon_results`; không sửa lifecycle settlement; không ghi horizon 30/60; không suy diễn horizon trống = 0.
- Không migration/schema, không sửa công thức outcome/scoring/bias/alert/P3–P6/middleware.

Không sửa: `scoring.ts`, `ledger.ts`, `bias-log.ts` write-path, `src/lib/backtest/settlement.ts`, `src/lib/backtest/digest.ts`, NH-03A/03B files, alert, middleware, schema/migration.

## 6. Không làm

- Không đổi công thức scoring, bias, win, `close_pct`, MFE/MAE, outcome formula, threshold, alert.
- Không đổi settlement immutability, không recompute outcome đã chốt, không backfill; không thực hiện Phase C.
- Không sửa F-03 (Pearson), F-04 (fallback giá), guard sampling trong NH-03C.
- Không sửa `settlement.ts`, `digest.ts`, không đổi cutoff/population/aggregate của health-power, signal-quality, setup-performance, readHorizonStats.
- Không thêm migration/schema.
- Không đổi AUTH-01/middleware; không thêm endpoint mới; không thêm UI mới.
- Không claim lợi nhuận, không Wilson CI cho claim chính, không biến backtest thành tín hiệu BUY/SELL.
- Không sửa NH-03A, NH-03B.

## 7. Tiêu chí nghiệm thu thiết kế

1. Tài liệu audit + design đã cập nhật theo quyết định: Phase A APPROVED; Phase B APPROVED WITH REDUCED SCOPE; Phase C NOT APPROVED (Phương án A).
2. Chốt `MAX_ROWS = 60000`; payload radar backtest thêm `window` additive; bump `radar-backtest-v2`; quy tắc diễn giải v1/v2 được ghi rõ.
3. `buildRadarBacktest` sort theo khóa đầy đủ `(day, logged_at, id)` trước khi dựng pool/RNG; chấp nhận `random` thay đổi một lần khi lên v2.
4. **Test bắt buộc Phase A:** PGlite chứng minh vượt trần giữ row mới nhất, tie-break `id`, trả về `(logged_at ASC, id ASC)`, `capped=true`, `rowsTotal > rowsScanned`, `oldestSelected/newestSelected`; dữ liệu ngoài cửa sổ và outcome không hợp lệ bị loại; hai lần gọi cùng dữ liệu cho cùng payload (kể cả `random`); unit test cùng multiset khác thứ tự input → cùng kết quả.
5. **Phase B:** chỉ `ORDER BY` ổn định + metadata `limits`/`window`/`horizonsWindow`; `rowsTotal` đúng population trước LIMIT; không đổi aggregate/population/cutoff; không sửa Pearson/fallback/settlement/digest; test ordering + metadata/capped.
6. **Phase C:** không thực hiện; chỉ ghi nhận trong tài liệu rằng horizon hiện có 7d/14d trên 46 pick; không suy diễn 30d/60d = 0.
7. CI 6/6 PASS; deploy VPS; xác minh API/SQL trên VPS; không phát sinh migration mới.

## 8. Câu hỏi mở — đã được Architect chốt (2026-12-26)

| Câu hỏi | Quyết định |
| --- | --- |
| 1. `MAX_ROWS` | Giữ 60.000; không nâng trần. |
| 2. `window` metadata | Đồng ý, additive; radar backtest bump `radar-backtest-v2`. |
| 3. Thứ tự RNG | Sort `(day, logged_at, id)`; chấp nhận `random` thay đổi một lần; không so sánh trực tiếp v1/v2. |
| 4. Phase B | Gộp phần ordering/metadata đã thu hẹp; Pearson và fallback giá tách task riêng. |
| 5. Horizon 30/60 | Phương án A; B/C là task riêng, không thực hiện. |
| 6. `health-power` cutoff | Chưa tự ý thêm `today - 14d`; cần xác minh semantics trước, giữ hành vi hiện tại. |
| 7. UI capped | Chưa thêm UI; giữ API-only. |
| 8. Test-only `maxRows` | Đồng ý, chỉ phục vụ test, không expose thành tham số API công khai. |

Không còn câu hỏi mở chặn implementation.

## 9. Phụ lục — SQL audit đã chạy trên VPS (chỉ đọc)

```sql
-- 1. Radar log
select count(*)::int as total, min(logged_at), max(logged_at) from radar_bias_log;

select o.horizon, count(*)::int as eligible_rows, min(l.logged_at) as oldest, max(l.logged_at) as newest
from radar_bias_log l join radar_bias_outcome o on o.log_id = l.id
where l.logged_at >= now() - interval '90 days' and l.logged_at <= now()
  and o.win is not null and o.close_pct is not null
group by o.horizon order by o.horizon;

select date_trunc('day', logged_at)::date as day, count(*)::int as n
from radar_bias_log where logged_at >= now() - interval '7 days' group by 1 order by 1;

-- 2. Picks / horizon results
select backtest_status, count(*)::int as n from top_recommendation_picks group by 1 order by 1;

select horizon_days, count(*)::int as n, count(distinct pick_id)::int as picks
from backtest_horizon_results group by 1 order by 1;

select p.backtest_status, p.backtest_horizon_days as settled_h,
  count(*)::int as picks,
  count(*) filter (where exists (select 1 from backtest_horizon_results h where h.pick_id=p.id and h.horizon_days=7))::int as has7,
  count(*) filter (where exists (select 1 from backtest_horizon_results h where h.pick_id=p.id and h.horizon_days=14))::int as has14,
  count(*) filter (where exists (select 1 from backtest_horizon_results h where h.pick_id=p.id and h.horizon_days=30))::int as has30,
  count(*) filter (where exists (select 1 from backtest_horizon_results h where h.pick_id=p.id and h.horizon_days=60))::int as has60,
  count(*) filter (where not exists (select 1 from backtest_horizon_results h where h.pick_id=p.id))::int as has_none
from top_recommendation_picks p
where p.backtest_status in ('EVALUATED','EXPIRED') and p.pick_kind='GENUINE' and p.has_setup = true
group by 1,2 order by 1,2;

select count(*)::int as mismatched
from backtest_horizon_results h join top_recommendation_picks p on p.id = h.pick_id
where p.backtest_horizon_days = h.horizon_days
  and (p.backtest_outcome is distinct from h.outcome
       or p.backtest_exit_r is distinct from h.exit_r
       or p.backtest_hit_day is distinct from h.hit_day);

-- 3. Trần các read path khác
select (select count(*) from health_scores where date >= current_date - 365)::int as health_365d,
       (select count(*) from health_scores where date >= current_date - 90)::int as health_90d,
       (select count(*) from recommendations where date >= current_date - 120)::int as rec_120d,
       (select count(*) from market_price_daily)::int as price_rows;
```

Ghi chú: tài liệu này chỉ audit + thiết kế; Phase A và Phase B (thu hẹp) đã được duyệt để implement theo đúng phạm vi trên. Không thực hiện Phase C, không sửa schema/migration, scoring, outcome formula, alert, settlement write-path hoặc middleware.
