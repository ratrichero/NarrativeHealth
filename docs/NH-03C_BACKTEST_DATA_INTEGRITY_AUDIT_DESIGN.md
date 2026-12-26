# NH-03C — Backtest Data Integrity: Audit & Design

- Ngày: 2026-12-26
- Trạng thái: **Audit + design — chờ duyệt phạm vi** (chưa sửa code, chưa deploy)
- Tiền đề: NH-03A (`c94cfe9`) và NH-03B (`bdecbd6`) đã CLOSED, VPS verified.
- Phạm vi audit: các read/write path của backtest Radar (`radar_bias_log` + `radar_bias_outcome`, `/api/admin/radar/backtest`) và backtest/track-record (`top_recommendation_picks`, `backtest_horizon_results`, `/api/admin/backtest/*`, `/api/track-record`).
- Không nằm trong phạm vi: scoring, bias, công thức outcome (`ledger.ts`/`bias-log.ts`), alert, P3–P6, middleware, schema/migration. Không đổi hành vi settlement (bất biến) nếu chưa được duyệt riêng.
- Dữ liệu đối chiếu: PostgreSQL production trên VPS, chỉ đọc (SELECT), lúc `2026-12-26T05:38Z`.

## 0. Cách đọc tài liệu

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

### 4.3 Radar backtest (`/api/admin/radar/backtest`)

Mục tiêu: giữ **row mới nhất** khi chạm trần, xác định thứ tự tie, công bố cắt dữ liệu.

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

- `MAX_ROWS` giữ mặc định 60.000 cho tới khi Architect chốt giá trị khác. Thêm option test-only `maxRows` (tương tự NH-03A/03B) để PGlite test được nhánh cắt.
- `rowsScanned` lấy từ chính query (hoặc đếm lại selected) để không lệch.
- `window = { since, until, basis: "newest-first (logged_at DESC, id DESC)", limit: MAX_ROWS, rowsTotal, rowsScanned, capped, oldestSelected, newestSelected }`.
- Thứ tự trả về `(logged_at ASC, id ASC)` để build deterministic.
- `buildRadarBacktest`: thêm khóa thứ tự nội bộ (ví dụ `orderKey = `${logged_at.toISOString()}|${id}`` truyền qua observation hoặc sort ngay trong read) và sắp xếp ngày/pool theo khóa đó trước khi chạy RNG. Đơn giản nhất: thêm `loggedAtMs`/`id` (optional) vào `RadarBacktestObservation`, mặc định dùng vị trí nếu thiếu (giữ tương thích test cũ), sort `valid` theo `day`, rồi `loggedAtMs`, rồi `id` trước khi dựng `byDay`/`picksPerDay`. Ghi rõ đây là thay đổi thứ tự có thể làm `random` khác bản cũ → bump `version` và ghi changelog.
- Nếu chọn giữ nguyên thứ tự cũ cho kết quả không đổi: vẫn phải tie-break SQL và truyền id; khi đó payload deterministic và `random` có thể đổi ở lần gọi đầu sau deploy. Cần Architect chốt hướng.
- Thêm test PGlite `src/lib/market/__tests__/radar-backtest-read-postgres.test.ts`:
  - dựng bảng `radar_bias_log` + `radar_bias_outcome`, cap nhỏ (`maxRows=3`), nhiều row mới/cũ và tie `logged_at`; khẳng định giữ **row mới nhất**, tie theo `id DESC`, `rowsTotal/rowsScanned/capped` đúng, window đúng.
  - dữ liệu dưới trần: `capped=false`, trả đủ; lọc đúng `horizon`, loại `win null`/`close_pct null`; cửa sổ `since…until` loại row ngoài.
  - hai lần gọi liên tiếp cùng dữ liệu → payload bằng nhau (hoặc `random` bằng nhau).
- Thêm unit test `buildRadarBacktest` với cùng multiset nhưng thứ tự input khác nhau → cùng kết quả; và test guard sampling (nếu sửa).

### 4.4 Các read path backtest khác — cùng convention

- **health-power** (`src/app/api/admin/backtest/health-power/route.ts`):
  - `health_scores` query: thêm cận trên `date <= today - minHorizon` (hoặc `until` chốt rõ, giữ đúng comment 14d nếu Architect đồng ý), `ORDER BY date DESC, coin_id ASC` (hoặc khóa ổn định tương ứng), `LIMIT N` + đếm `rowsTotal`/`capped`.
  - `market_price_daily`: lọc `date >= since AND date <= today`, `ORDER BY coin_id ASC, date ASC`, `LIMIT` + metadata; hiện 29.387 row < 300.000.
  - Sửa Pearson: với mỗi feature, lọc cặp đồng thời `feature != null && fwd[h] != null` rồi mới gọi `pearson`. Không dùng `pairs.map(get).filter(...)` rời rạc.
  - Trả `window`/`note` khi `capped` để UI có thể hiển thị (card hiện nằm trong `<details>`; không bắt buộc thêm UI mới trong NH-03C).
- **signal-quality** (`src/app/api/admin/backtest/signal-quality/route.ts`):
  - Thêm `ORDER BY` + `limit` metadata như trên; price có cận ngày.
  - Sửa `closeAt`: truyền ngày gốc `r.date` hoặc bỏ `h` khỏi phép cộng fallback: `t2 = target + k ngày (k=1..3)`; dừng khi `t2 > today`. Thêm unit test cho nhánh thiếu nến target (ví dụ target=2026-01-10 thiếu, 2026-01-11 có → dùng 2026-01-11; không được nhảy tới +h ngày).
  - Lưu ý: sửa fallback có thể đổi số liệu của các sample trước đây rơi vào fallback; cần ghi rõ và bump version/hiển thị nếu Architect duyệt. Nếu Architect muốn giữ số liệu cũ, tách bug fix ra task riêng; ít nhất NH-03C phải ghi nhận.
- **setup-performance** (`src/app/api/admin/backtest/setup-performance/route.ts`):
  - `ORDER BY data_date DESC, id DESC`, giữ `LIMIT 4000` hoặc nâng (chốt sau), trả `window { from: cutoff, rowsTotal, rowsScanned, capped, limit }`. Hiện 160–213 pick nên không đổi số liệu.
- **track-record horizons** (`src/lib/backtest/track-record-read.ts` `readHorizonStats`):
  - `ORDER BY horizon_days ASC, pick_id ASC` (hoặc `id`), limit 20.000 + metadata; hiện 92 row nên không đổi số liệu. Không sửa `readTrackRecord` (đã đúng convention).
- **settlement/status** (`src/lib/backtest/settlement.ts`):
  - Thêm `ORDER BY data_date ASC, id ASC` cho pending picks; thêm cận ngày `lte(today)` cho price rows và `ORDER BY coin_id, date`; nếu pending vượt 5.000 thì công bố `truncated`/`pendingBeyondLimit` (hiện 21). Không đổi logic chốt/giá trị.
- **digest** (`src/lib/backtest/digest.ts` L107/L121 `.limit(5000)`): kiểm tra và áp cùng convention nếu thuộc backtest digest; hiện không thấy vấn đề nhưng nên rà khi implement.

### 4.5 Tính toàn vẹn `backtest_horizon_results` — đề xuất xử lý (cần quyết định)

Đây là vấn đề dữ liệu (ghi nhận outcome), không chỉ read-path. Đề xuất tách quyết định:

- **Phương án A — Chỉ công bố (khuyến nghị cho NH-03C read-only):** thêm coverage metadata vào payload nơi đọc horizon (nếu Architect duyệt) hoặc ghi tài liệu: `horizons` chỉ gồm horizon đã có row; không suy diễn horizon vắng = 0. Không recompute/không backfill. Ghi rõ giới hạn hiện tại: 92 row, 7/14d, 46 pick; 30/60d trống; 90 pick legacy + 3 pick h14 không có row.
- **Phương án B — Backfill một lần (task riêng, cần duyệt riêng):** dùng nến `market_price_daily` hiện có để tính outcome cho các horizon đã đóng của pick settled nhưng thiếu row, ghi append-only vào `backtest_horizon_results` (idempotent `ON CONFLICT DO NOTHING`), có `run_id`, báo cáo số lượng/không ghi đè row cũ. Đụng cam kết "kết quả đã chốt là bất biến" theo nghĩa bổ sung dữ liệu mới (không sửa row cũ); cần Architect quyết định.
- **Phương án C — Sửa lifecycle settlement để ghi horizon dài hơn trong tương lai:** khi pick đã settled h=14 nhưng đến hạn 30/60, cần job riêng đọc pick EVALUATED/EXPIRED và ghi row horizon mới (không đổi `top_recommendation_picks`). Đây là thay đổi write-path/settlement, ngoài phạm vi "data integrity read-path"; nếu làm phải thiết kế riêng (advisory lock, idempotent, coverage BT-07).

Đề xuất: NH-03C chỉ làm read-path + convention + audit metadata (Phương án A); B/C để task sau khi Architect duyệt. Nếu Architect muốn NH-03C bao gồm B/C, cần mở rộng phạm vi và duyệt riêng.

## 5. Phạm vi thực thi đề xuất (chờ duyệt)

### Phase A — Sửa lỗi trọng tâm (bắt buộc cho NH-03C)

| File | Thay đổi |
| --- | --- |
| `src/lib/market/radar-backtest-read.ts` | CTE `eligible`/`totals`/`selected`; `ORDER BY logged_at DESC, id DESC LIMIT`; trả `window`, `rowsTotal/rowsScanned/capped`; option test-only `maxRows`. |
| `src/lib/market/radar-backtest.ts` | Sắp xếp input xác định theo `(day, loggedAt, id)` trước khi build; bump version nếu thứ tự thay đổi; giữ công thức hiện có. |
| `src/lib/market/__tests__/radar-backtest-read-postgres.test.ts` (mới) | PGlite: cap giữ row mới nhất, tie theo id, metadata, cửa sổ, lọc outcome/horizon, tất định. |
| `src/lib/market/__tests__/radar-backtest.test.ts` | Thêm test thứ tự input / deterministic. |
| `src/app/api/admin/radar/backtest/route.ts` | Có thể không đổi nếu `readRadarBacktest` trả `window`; test route (auth middleware) nếu chưa có. |

### Phase B — Cùng convention cho read path liên quan (đề nghị gộp NH-03C)

| File | Thay đổi |
| --- | --- |
| `src/app/api/admin/backtest/health-power/route.ts` | `ORDER BY` + cận ngày + `window/capped`; sửa cặp Pearson lọc đồng thời. |
| `src/app/api/admin/backtest/signal-quality/route.ts` | `ORDER BY` + cận ngày + `window/capped`; sửa fallback `target + k` ngày. |
| `src/app/api/admin/backtest/setup-performance/route.ts` | `ORDER BY data_date DESC, id DESC`; `window` metadata. |
| `src/lib/backtest/track-record-read.ts` | `readHorizonStats` `ORDER BY` + limit metadata (không đổi `readTrackRecord`). |
| `src/lib/backtest/settlement.ts` | `ORDER BY` cho pending; price có cận trên + thứ tự; công bố truncation nếu có (không đổi logic chốt). |
| Tests tương ứng | Unit/PGlite cho fallback giá, Pearson cặp lọc, thứ tự/cắt dữ liệu. |
| `docs/Upgrade.md` | Ghi thay đổi hành vi read-path + số liệu (nếu có) + version. |

### Phase C — Ngoài phạm vi mặc định (cần duyệt riêng)

- Backfill `backtest_horizon_results` cho 30/60 và cho pick legacy/thiếu row (Phương án B).
- Job/đường ghi horizon dài hơn sau khi pick đã settled (Phương án C).
- Bất kỳ migration/schema, sửa công thức outcome/scoring/bias/alert/P3–P6/middleware.

Không sửa: `scoring.ts`, `ledger.ts`, `bias-log.ts` write-path, NH-03A/03B files, alert, middleware, schema/migration.

## 6. Không làm

- Không đổi công thức scoring, bias, win, `close_pct`, MFE/MAE, outcome formula, threshold, alert.
- Không đổi settlement immutability, không recompute outcome đã chốt, không backfill trong Phase A/B.
- Không thêm migration/schema.
- Không đổi AUTH-01/middleware.
- Không thêm endpoint mới; không thêm UI mới (radar backtest hiện là API-only; có thể thêm ghi chú UI sau nếu Architect duyệt).
- Không claim lợi nhuận, không Wilson CI cho claim chính, không biến backtest thành tín hiệu BUY/SELL.
- Không sửa NH-03A, NH-03B.

## 7. Tiêu chí nghiệm thu thiết kế (để Architect duyệt implement)

1. Tài liệu audit + design này được Architect review và duyệt phạm vi (Phase A, Phase B, Phase C).
2. Chốt giá trị `MAX_ROWS` cho radar backtest (đề xuất giữ 60.000) và chấp nhận thêm field `window` vào payload (additive) + bump version nếu số liệu đổi.
3. Chốt cách xử lý thứ tự trong `buildRadarBacktest` (sort theo `logged_at, id` và chấp nhận `random` đổi một lần, hay giữ kết quả cũ bằng cách khác).
4. Phase A: PGlite test chứng minh khi vượt trần giữ row mới nhất, tie-break theo `id`, `capped=true`, `rowsTotal > rowsScanned`; hai lần gọi cùng dữ liệu cho cùng kết quả; dữ liệu dưới trần không đổi kết quả so với trước (trừ thay đổi version đã công bố).
5. Phase B: `ORDER BY` + cận ngày + metadata cho các read path; test Pearson lọc cặp; test fallback giá target + k; không đổi kết quả khi chưa chạm trần (trừ bug fix fallback đã duyệt).
6. Phase C (nếu duyệt): backfill idempotent append-only, không ghi đè row cũ, có `run_id`, báo cáo trước/sau; hoặc job horizon dài hơn có lock/idempotent.
7. CI 6/6 PASS; deploy VPS; xác minh API/SQL trên VPS; không phát sinh migration mới ở Phase A/B.

## 8. Câu hỏi mở cần Architect duyệt

1. `MAX_ROWS` radar backtest giữ 60.000 hay nâng lên (ví dụ 100.000/500.000)? Có áp trần theo từng ngày/horizon không?
2. Chấp nhận payload thêm `window { since, until, basis, limit, rowsTotal, rowsScanned, capped, oldestSelected, newestSelected }` và bump `radar-backtest-v2`? (additive, không phá client hiện có)
3. Thứ tự xây dựng backtest: sort theo `(logged_at, id)` → `random` có thể đổi một lần so với bản cũ; đồng ý bump version và ghi docs, hay muốn giữ nguyên số cũ bằng cách khác?
4. Phase B gộp vào NH-03C hay tách task? Đặc biệt bug fallback `signal-quality` (sửa sẽ đổi số liệu các sample thiếu nến) — sửa ngay trong NH-03C hay tách riêng?
5. Horizon 30/60 trống và pick legacy/3 pick h14 thiếu row: xử lý theo Phương án A (chỉ công bố/ghi docs), B (backfill task riêng) hay C (sửa lifecycle task riêng)?
6. `health-power` có cần lọc cận trên `today - 14d` như comment nói không? (hiện chưa có)
7. Có cần thêm UI/card hiển thị `capped` cho radar backtest không, hay giữ API-only trong NH-03C?
8. Test-only `maxRows` option cho `readRadarBacktest` có được chấp nhận (theo convention NH-03A/03B)?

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

Ghi chú: không sửa code, schema, migration, DB, scoring, outcome formula, alert, backtest write-path hoặc middleware. Chờ Architect duyệt phạm vi trước khi implement.
