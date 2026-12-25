# NH-03B — Accuracy & Consistency Design Review (REVISED)

- Ngày: 2026-12-25 (bản đầu) · Cập nhật: 2026-12-25 (sửa theo phản biện Architect)
- Trạng thái: **Design review — chờ Architect review vòng cuối** (chưa triển khai, chưa giao agent implement)
- Vai trò: Planner/Architect = người dùng; Coding Agent = Buffy
- Phạm vi: đo lường và đánh giá độ tin cậy của prediction trên `radar_bias_log` + `radar_bias_outcome` (và các nguồn liên quan). **Không** tối ưu scoring, không đổi bias, không điều chỉnh threshold, không biến Radar thành hệ thống BUY/SELL.
- Tiền đề: NH-03A đã CLOSED (commit `c94cfe9`, VPS verified). NH-03B **thiết kế trước**, chỉ đo lường.

## 0. Cách đọc tài liệu

- §1 nguyên tắc và ràng buộc.
- §2 nguồn dữ liệu (đã xác minh với code thực tế).
- §3–§6 bốn phần NH-03B (03B-1 … 03B-4), mỗi phần có: câu hỏi nghiên cứu, định nghĩa metric, SQL pseudocode, rủi ro.
- §7 API/UI contract đề xuất.
- §8 danh sách file dự kiến.
- §9 giới hạn và những việc không làm.
- §10 tiêu chí nghiệm thu thiết kế.
- §11 câu hỏi mở còn lại.
- §12 changelog các điểm đã sửa.

## 1. Nguyên tắc và ràng buộc

1. **Measurement only.** Không sửa `scoring.ts`, công thức outcome trong `ledger.ts`/`bias-log.ts`, bias/score/threshold/prediction logic, P3–P6, backtest read-path, alert suppression/counterForecast, schema/migration/retention, middleware.
2. **Read-only.** Chỉ SELECT trên bảng hiện có. Không ghi DB, không recompute outcome.
3. **Không Wilson CI cho claim chính.** Quan sát tương quan (snapshot lặp) làm Wilson CI sai lệch. Báo cáo số đếm + tỷ lệ thô; nếu dùng CI phải cluster-robust/episode-level và ghi rõ.
4. **Latency = `logged_at` → `computed_at`**, bao gồm horizon. Không gọi là thời gian xử lý thuần. Tách theo trạng thái outcome (xem §4).
5. **Outcome status giữ nguyên:** IMMATURE / PENDING / RECORDED_UNVERIFIED / INCOMPLETE; ERROR không gán cho row nào.
6. **Snapshot ≠ prediction độc lập.** Episode chỉ đo cấu trúc dữ liệu và mức độ lặp, không phải quan sát độc lập thống kê, không tính accuracy theo episode.
7. **Directional win ≠ entry-aware win.** `side` là universe (gainer/loser/unusual), không phải hướng dự đoán.
8. **RECORDED_UNVERIFIED chưa chứng minh cửa sổ nến đầy đủ.**
9. **Chưa được duyệt:** NH-03C, Wilson CI vận hành, outcome recompute, retention, migration.

## 2. Nguồn dữ liệu

### 2.1 Bảng chính (xác minh schema tại `src/db/schema.ts`)

- `radar_bias_log` (migration 0037): `id, logged_at, symbol, side, price, bias, prev_bias, bias_changed, score, entry_quality, composite, cluster_id/label/size/leader/laggard, btc_price, regime, engine_version, invalidation_price, …` (feature đầu vào).
- `radar_bias_outcome` (migration 0037): `id, log_id, horizon, computed_at, close_pct, btc_return_pct, relative_pct, mfe_pct, mae_pct, win, atr_multiple, invalidation_hit`. Unique `(log_id, horizon)`.

### 2.2 Nguồn liên quan (chỉ đọc, không join bắt buộc)

- Track record settled picks (`top_recommendation_picks` + `backtest_horizon_results`): population có setup (entry zone, TP/SL). Dùng cho 03B-4. Xác minh field thực tế tại `src/lib/backtest/track-record-read.ts`:
  - `backtestStatus` ∈ {PENDING, settled outcomes}; settled rows có `backtestOutcome` ∈ {TP1_WIN, TP2_WIN, SL_LOSS} (và có thể khác).
  - `backtestEntryFilled` (boolean | null): entry có khớp không.
  - `backtestExitR` (number | null): gross R.
  - `backtestHitDay` (number | null): ngày chạm.
  - `backtestHorizonDays` (number | null): horizon đã chốt.
  - `backtestEvaluatedAt` (Date | null): thời điểm chốt.
  - `entryMid, stopLoss, tp1` (string | null): giá vào/SL/TP.
  - `direction` (string): hướng pick.
  - Filter công khai: `pickKind = 'GENUINE'`, `hasSetup = true`, không phải tokenized equity.
- `radar_cluster_alert_log` + outcome: alert-level precision. Ngoài phạm vi NH-03B trừ khi cần đối chiếu.

### 2.4 Selected set algorithm (dùng chung cho mọi metric bias-log)

Tất cả metric trên `radar_bias_log` phải dùng **cùng một tập row đã chọn**. Không được để mỗi metric tự lọc cửa sổ và tự áp giới hạn.

Pseudocode:

```sql
-- 1. Tổng số row trong cửa sổ (để biết có bị cắt không)
SELECT count(*)::int AS rows_total
FROM radar_bias_log
WHERE logged_at >= :since AND logged_at <= :until;

-- 2. Chọn tối đa 500.000 row mới nhất theo (logged_at DESC, id DESC)
--    (stable ordering; tie-break bằng id).
WITH selected AS (
  SELECT id, logged_at, symbol, side, bias, ...
  FROM radar_bias_log
  WHERE logged_at >= :since AND logged_at <= :until
  ORDER BY logged_at DESC, id DESC
  LIMIT :max_log_rows   -- mặc định 500.000
)

-- 3. Boundary row: row gần nhất TRƯỚC tập phân tích cho mỗi (symbol, side).
--    Dùng cho episode continuity. KHÔNG cộng vào snapshot count của cửa sổ.
, boundary AS (
  SELECT DISTINCT ON (l.symbol, l.side)
         l.symbol, l.side, l.logged_at, l.bias, l.id
  FROM radar_bias_log l
  JOIN (SELECT DISTINCT symbol, side FROM selected) s
    ON s.symbol = l.symbol AND s.side = l.side
  WHERE (l.logged_at, l.id) < (SELECT min(logged_at), min(id) FROM selected)
     -- hoặc l.logged_at < :since khi không bị cắt
  ORDER BY l.symbol, l.side, l.logged_at DESC, l.id DESC
)

-- 4. selected_log_rows = selected UNION boundary (boundary đánh dấu in_window=false)
--    Mọi metric directional, latency, episode tham chiếu selected_log_rows.
```

Báo cáo bắt buộc: `rowsTotal`, `rowsScanned` (số selected in-window), `capped` (rowsTotal > rowsScanned), `boundaryRows` (số boundary). Boundary rows phục vụ episode continuity, **không** tính vào snapshot count của cửa sổ.

### 2.3 Trường hợp dùng làm “hướng dự đoán”

- `bias` ∈ {continuation, flush-bounce, breakout, accumulation, exhaustion, breakdown} (và có thể neutral). Bullish: continuation/flush-bounce/breakout/accumulation. Bearish: exhaustion/breakdown. Neutral: không có win directional (chỉ lưu tham chiếu).
- `win` trong outcome = đúng chiều bias (price up cho bullish, price down cho bearish) — directional, không xét entry.
- `side` ∈ {gainer, loser, unusual} = universe tab, không phải hướng.

## 3. 03B-1 — Directional metrics theo horizon và bias

### 3.1 Câu hỏi nghiên cứu

1. Tỷ lệ directional win của từng bias theo từng horizon là bao nhiêu?
2. Bias nào có win rate cao/thấp; có bias nào “luôn đúng chiều” nhưng biên độ nhỏ?
3. Có khác biệt giữa các universe (side gainer/loser/unusual) không?
4. `engine_version` khác nhau có cho kết quả khác không (so engine cũ/mới)?
5. `regime` (risk-on/off) có điều chỉnh win rate không?
6. Neutral có nên được loại khỏi hit rate không? (đã làm trong ledger; giữ nhất quán).

### 3.2 Định nghĩa metric

- `directional_win_rate(horizon, bias)` = `count(win = true) / count(win is not null)` trong nhóm `(horizon, bias)`, chỉ trên row có outcome với `close_pct` khác null và `win` không null.
- **Đây là snapshot-weighted descriptive metric**, không phải independent prediction accuracy. Không dùng để tuyên bố khả năng dự báo tổng quát. Không có Wilson CI. Không suy ra profitability.
- `directional_n` = số outcome hợp lệ trong nhóm.
- `avg_return_pct`, `avg_relative_pct` (vs BTC), `avg_mfe_pct`, `avg_mae_pct` theo nhóm.
- **Population khác nhau:** `directional_win_rate` loại neutral (win = null). `avg_return_pct` tính trên tất cả row có `close_pct` (kể cả neutral). Hai metric có thể dùng hai mẫu số khác nhau — phải ghi rõ trong UI/definitions, không để người đọc hiểu cùng mẫu.
- **Mẫu số bắt buộc hiển thị:** `n_with_close` (row có `close_pct`), `n_directional` (row có `win IS NOT NULL`), `wins` (row `win = true`). API và UI phải thể hiện rõ mẫu số riêng của `avg_return_pct` và `directional_win_rate`.
- `win_rate_by_side` = cùng metric nhưng nhóm thêm `side`.
- `win_rate_by_regime` = nhóm thêm `regime`.
- `win_rate_by_engine` = nhóm thêm `engine_version`.

### 3.3 Breakdown engine_version và regime

- Báo cáo **riêng theo từng chiều** (engine_version một bảng; regime một bảng), không tạo cross-product quá lớn.
- Có `n` cho từng nhóm.
- Giữ cả giá trị null/unknown (engine_version null → nhóm "unknown"; regime null → nhóm "unknown").
- **Không suy luận causal engine performance:** engine cũ/mới có thể hoạt động ở giai đoạn thị trường khác nhau; win rate khác không chứng minh engine mới tốt hơn.

### 3.4 SQL pseudocode

```sql
-- Directional win rate theo horizon × bias (chỉ row có outcome hợp lệ)
SELECT o.horizon,
       l.bias,
       count(*) FILTER (WHERE o.close_pct IS NOT NULL) AS n_with_close,
       count(*) FILTER (WHERE o.win IS NOT NULL) AS n_directional,
       count(*) FILTER (WHERE o.win = true) AS wins,
       round(100.0 * count(*) FILTER (WHERE o.win = true)
             / nullif(count(*) FILTER (WHERE o.win IS NOT NULL), 0), 2) AS win_rate_pct,
       avg(o.close_pct) AS avg_return_pct_all_with_close,
       avg(o.relative_pct) AS avg_relative_pct,
       avg(o.mfe_pct) AS avg_mfe_pct,
       avg(o.mae_pct) AS avg_mae_pct
FROM radar_bias_log l
JOIN radar_bias_outcome o ON o.log_id = l.id
WHERE l.logged_at >= :since AND l.logged_at <= :until
  AND o.close_pct IS NOT NULL
GROUP BY o.horizon, l.bias
ORDER BY o.horizon, l.bias;
```

Biến thể: GROUP BY thêm `l.side`, `l.regime`, `l.engine_version`. Áp dụng cùng cutoff/capped như NH-03A (max 500.000 row mới nhất theo `(logged_at, id)`).

### 3.5 Rủi ro / lưu ý

- Outcome win là directional, không xét entry → không thay thế entry-aware.
- Population `radar_bias_log` = mọi snapshot (kể cả lặp) → pseudo-replication (xem §5).
- `close_pct` = close nến 1h gần mốc horizon → có thể lệch nếu cửa sổ nến thiếu (RECORDED_UNVERIFIED).
- Không dùng Wilson CI cho win rate claim; báo n + tỷ lệ thô.

## 4. 03B-2 — Độ trễ outcome và ảnh hưởng outcome tính muộn

### 4.1 Câu hỏi nghiên cứu

1. Vì sao một số outcome chỉ được ghi nhận sau nhiều ngày?
2. Độ trễ tập trung ở horizon nào, bias nào, symbol nào?
3. Đây là backlog scheduler, lỗi lấy dữ liệu, hay đặc tính cơ chế?
4. Outcome tính muộn có làm sai lệch so sánh giữa các horizon không?
5. Có giai đoạn scheduler dừng (gap lớn trong `computed_at`) không?

### 4.2 Định nghĩa metric — tách theo trạng thái outcome

**Không gộp các trạng thái vào một latency metric.**

| Trạng thái | Cách đo |
| --- | --- |
| RECORDED_UNVERIFIED (`close_pct != null`) | Latency = `logged_at` → `computed_at` (đã có NH-03A). |
| INCOMPLETE (`close_pct == null`, có outcome) | Thời gian đến lần ghi nhận incomplete; **không** gọi là successful outcome latency. Ghi nhận riêng là `incomplete_recording_latency`. |
| PENDING đã trưởng thành (không có outcome, đã qua horizon) | `overdue_pending_seconds = asOf - (logged_at + horizon_hours * 3600)`. Đo backlog chưa được xử lý. |
| IMMATURE (chưa tới horizon) | Chưa đo late outcome. |

- `excess_delay_seconds` = `latency_seconds - horizon_hours * 3600` (phần vượt quá horizon) cho RECORDED_UNVERIFIED.
- `late_outcome` (chỉ cho RECORDED_UNVERIFIED) = `excess_delay_seconds > threshold`.
- Late thresholds: báo cáo cả 1h, 6h, 24h excess delay dưới dạng **sensitivity buckets**, không chọn ngưỡng vận hành. Ghi chú: mốc 1h có thể bị ảnh hưởng bởi cách căn chỉnh nến 1h và thời điểm snapshot, nên không mặc định mọi outcome vượt quá 1h đều là lỗi scheduler.
- `late_rate(horizon)` = số outcome late / tổng outcome của horizon (chỉ RECORDED_UNVERIFIED).
- Breakdown: theo horizon, bias, side, symbol (top N symbol có latency cao), ngày.

### 4.3 SQL pseudocode

```sql
-- Latency theo horizon cho RECORDED_UNVERIFIED
SELECT o.horizon,
       count(*) AS n,
       min(extract(epoch FROM (o.computed_at - l.logged_at))) AS min_latency_s,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))) AS median_latency_s,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))) AS p95_latency_s,
       count(*) FILTER (WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours*3600 + 3600) AS late_1h,
       count(*) FILTER (WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours*3600 + 21600) AS late_6h,
       count(*) FILTER (WHERE extract(epoch FROM (o.computed_at - l.logged_at)) > h.hours*3600 + 86400) AS late_24h
FROM radar_bias_log l
JOIN radar_bias_outcome o ON o.log_id = l.id
JOIN (VALUES ('1h',1),('4h',4),('24h',24),('3d',72),('7d',168)) AS h(horizon,hours)
  ON h.horizon = o.horizon
WHERE l.logged_at >= :since AND l.logged_at <= :until
  AND o.close_pct IS NOT NULL
GROUP BY o.horizon, h.hours
ORDER BY h.hours;
```

```sql
-- INCOMPLETE recording latency (không gọi là successful outcome latency)
SELECT o.horizon,
       count(*) AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))) AS median_seconds
FROM radar_bias_log l
JOIN radar_bias_outcome o ON o.log_id = l.id
WHERE l.logged_at >= :since AND l.logged_at <= :until
  AND o.close_pct IS NULL
GROUP BY o.horizon;
```

```sql
-- Overdue pending (PENDING đã trưởng thành, chưa có outcome)
SELECT h.horizon, h.hours,
       count(*) AS n_pending_overdue,
       percentile_cont(0.5) WITHIN GROUP (
         ORDER BY extract(epoch FROM (:asOf::timestamptz - (l.logged_at + make_interval(hours => h.hours))))
       ) AS median_overdue_seconds
FROM radar_bias_log l
CROSS JOIN (VALUES ('1h',1),('4h',4),('24h',24),('3d',72),('7d',168)) AS h(horizon,hours)
WHERE l.logged_at >= :since AND l.logged_at <= :until
  AND l.logged_at <= :asOf::timestamptz - make_interval(hours => h.hours)
  AND NOT EXISTS (SELECT 1 FROM radar_bias_outcome o WHERE o.log_id = l.id AND o.horizon = h.horizon)
GROUP BY h.horizon, h.hours;
```

```sql
-- Top symbol có latency cao (theo horizon, median latency) — RECORDED_UNVERIFIED
SELECT l.symbol, o.horizon, count(*) AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))) AS median_latency_s
FROM radar_bias_log l JOIN radar_bias_outcome o ON o.log_id = l.id
WHERE l.logged_at >= :since AND l.logged_at <= :until
  AND o.close_pct IS NOT NULL
GROUP BY l.symbol, o.horizon
HAVING count(*) >= :min_n
ORDER BY median_latency_s DESC
LIMIT :top_n;
```

```sql
-- Outcome recording activity by day (KHÔNG suy ra scheduler downtime)
SELECT date_trunc('day', computed_at) AS day,
       count(*) AS outcomes_recorded,
       min(computed_at) AS first_computed,
       max(computed_at) AS last_computed
FROM radar_bias_outcome
WHERE computed_at >= :since
GROUP BY 1 ORDER BY 1;
```

### 4.4 Rủi ro / lưu ý

- Latency gồm horizon; không nhầm với thời gian xử lý thuần.
- Outcome muộn có thể làm win rate của horizon dài bị lệch nếu backlog tập trung ở một giai đoạn (regime khác).
- SQL scheduler gap hiện tại chỉ là thống kê hoạt động ghi nhận outcome theo ngày, **không chứng minh scheduler downtime**. Không có run ID thì không thể suy ra downtime từ khoảng cách giữa các row. Không kết luận downtime khi chưa có nguồn log thực thi scheduler độc lập.
- Không recompute; chỉ mô tả.

## 5. 03B-3 — Pseudo-replication và episode (CHỈ CẤU TRÚC, KHÔNG ACCURACY)

### 5.1 Câu hỏi nghiên cứu

1. Bao nhiêu snapshot là lặp lại cùng (symbol, side, bias) trong cửa sổ?
2. Effective sample size (số episode) nhỏ hơn số snapshot bao nhiêu?
3. Có symbol/side nào tạo ra phần lớn snapshot lặp (dominant stream) không?
4. Độ nhạy theo G (1h, 2h, 4h, 8h, 12h, 24h, 72h) lớn đến đâu về số episode?

### 5.2 Định nghĩa metric (chỉ cấu trúc, không accuracy)

- `snapshot_count` = số row trong cửa sổ (đã có NH-03A).
- `episode_count(G)` = số episode theo G (đã có NH-03A).
- `episode_to_snapshot_ratio(G)` (tên hiển thị; có thể dùng `episode_compression_ratio`) = `episode_count / snapshot_count`. Đây chỉ là tỷ lệ cấu trúc mức độ gom nhóm snapshot, **không** phải effective sample size và **không** chứng minh episode là quan sát thống kê độc lập.
- `dominant_stream_share` = max count stream / tổng count.
- `gap_distribution` = phân phối gap giữa snapshot liên tiếp (đã có NH-03A buckets).
- `episode_touching_window`, `episodes_started_in_window`, `episodes_started_before_window` (đã có NH-03A).

**Bỏ hoàn toàn:** `episode_level_win_rate`, `sensitivity_range` của win rate, và mọi episode accuracy. Episode không được coi là quan sát độc lập thống kê. Lấy snapshot đầu tiên của episode làm đại diện không giải quyết được vấn đề độc lập; nó chỉ thay đổi cách chọn mẫu.

### 5.3 SQL pseudocode

Tận dụng CTE episode đã có trong `prediction-quality-read.ts` (counts only). Thêm dominant stream:

```sql
-- Dominant stream share
SELECT symbol, side, count(*) AS n,
       round(100.0 * count(*) / sum(count(*)) OVER (), 2) AS share_pct
FROM radar_bias_log
WHERE logged_at >= :since AND logged_at <= :until
GROUP BY symbol, side
ORDER BY n DESC
LIMIT :top_n;
```

Episode CTE (đã có) giữ nguyên, chỉ xuất counts, không join outcome win.

### 5.4 Rủi ro / lưu ý

- Episode ≠ quan sát độc lập; không dùng cho CI.
- G chưa chốt; báo cáo độ nhạy số lượng episode, không chọn G chính thức trong NH-03B (cần dữ liệu thêm + Architect duyệt).
- `episodes_started_before_window` là tiếp nối quan sát từ row biên, không phải thời điểm bắt đầu thật.

## 6. 03B-4 — Directional outcome vs entry-aware outcome (Hướng A, CHỐT)

### 6.1 Quyết định

**APPROVED — Hướng A.** Không migration. Không thêm setup vào `radar_bias_log`.

Báo cáo hai nguồn độc lập:
- Directional outcome từ `radar_bias_log` + `radar_bias_outcome`.
- Entry-aware outcome từ track record settled picks.

**Không gọi đây là so sánh trực tiếp trên cùng population.** Không join theo symbol + thời điểm gần nhất để tạo kết luận tương đương từng prediction. Không tính delta directional win rate và entry-aware win rate như thể cùng mẫu. Track record chỉ chứa population có setup, còn bias log chứa các snapshot rộng hơn.

Hướng B (mở rộng schema) nằm ngoài scope (task riêng nếu cần, duyệt riêng).

### 6.2 Câu hỏi nghiên cứu

1. Directional win (giá đúng chiều bias) khác entry-aware win (entry khớp + TP trước SL) về bản chất như thế nào?
2. Tỷ lệ entry fill là bao nhiêu trong population track record?
3. Có bias nào directional win cao nhưng entry-aware win thấp không? (chỉ mô tả, không claim so sánh mẫu).
4. Giới hạn diễn giải: khi nào directional win không đủ để kết luận hiệu quả giao dịch?

### 6.3 Định nghĩa metric

- **Directional win**: `outcome.win` (đã có) — giá đi đúng chiều bias trong horizon.
- **Entry-aware**: từ track record settled picks (population có setup):
  - `entryFilled` = `backtestEntryFilled` (boolean | null). `null` = unknown, **không** tự tính thành unfilled.
  - `outcome` = `backtestOutcome` ∈ {TP1_WIN, TP2_WIN, SL_LOSS, …}.
  - `backtestExitR` = gross R (stored).
  - `exitRNet` = net R, **tính tại thời điểm đọc** bằng `computeNetR(backtestExitR, costR)` (reuse công thức hiện có; không tự bổ sung net R hay funding assumptions mới).
  - `backtestHorizonDays`, `backtestHitDay`, `backtestEvaluatedAt`.
  - Metric: fill rate, TP hit rate, SL hit rate, net R, MFE/MAE (nếu có).
- **API trả gì:** endpoint trả `directionalSummary` (từ bias log) và `entryAwareReference`. Nếu trả summary thực tế, phải reuse track-record read model và công thức hiện có (không tự viết lại công thức settled pick). Nếu chỉ trả tham chiếu/link, phải ghi rõ trong contract. Population note bắt buộc.
- **So sánh**: trình bày song song hai nguồn với population note; không claim so sánh trực tiếp. Không join gần đúng, không delta hai population.

### 6.4 Xác minh field trước implement

Trước khi implement phải xác nhận chính xác các field và quy tắc settled pick hiện có (đã xác minh §2.2). Không tự giả định `entryFilled`, `firstEvent`, `net R` tồn tại đúng như mô tả. Lưu ý: không có field `firstEvent` trong schema; thứ tự TP/SL suy ra từ `backtestOutcome` và `backtestHitDay`.

### 6.5 SQL pseudocode

```sql
-- Directional (đã có) — tóm tắt theo horizon
SELECT horizon, count(*) AS n, count(*) FILTER (WHERE win = true) AS wins
FROM radar_bias_outcome
WHERE close_pct IS NOT NULL
GROUP BY horizon;

-- Entry-aware: reuse track-record read model (không SQL trực tiếp ở đây);
-- endpoint NH-03B trả summary thực tế (reuse công thức hiện có) hoặc link tham chiếu,
-- kèm population note. Không trộn population, không join gần đúng.
```

### 6.6 Rủi ro / lưu ý

- Không được đồng nhất directional win với lợi nhuận giao dịch.
- Không được suy ra entry-aware từ directional.
- Nếu sau này cần so sánh trực tiếp → cần Hướng B (migration riêng, duyệt riêng).

## 7. API/UI contract đề xuất

### 7.1 API

- Endpoint mới (đề xuất): `GET /api/admin/radar/accuracy-consistency?days=7|30|90` (admin, AUTH-01).
- Envelope: `{ success: true, data: AccuracyConsistencyPayload }` / `{ success: false, error }` + 500 khi lỗi.
- Payload đề xuất (đọc-only, tổng hợp):
  - `version`: `"accuracy-consistency-v1"`.
  - `window`: reuse window shape từ NH-03A (days, since, until, rowsTotal, rowsScanned, capped, basis).
  - `directional`: `{ byHorizonBias, byHorizonSide, byHorizonRegime, byHorizonEngine }` (mỗi phần có n).
  - `latency`: reuse NH-03A + `excessDelay`, `lateCounts` (1h/6h/24h), `incompleteLatency`, `overduePending`, `topLateSymbols`, `recordingActivityByDay`.
  - `pseudoReplication`: `{ snapshots, episodesByG, dominantStreams, gapDistribution }` (counts only, không accuracy).
  - `directionalVsEntryAware`: `{ directionalSummary, entryAwareReference, populationNote }`. `entryAwareReference` là summary thực tế reuse track-record read model (field gross/net phân biệt rõ) hoặc link tham chiếu — phải ghi rõ trong contract; không tự viết lại công thức settled pick.
  - `definitions`, `limitations`.
- Không thêm param mới ngoài `days` (và test-only maxLogRows/maxDailySymbolRows như NH-03A).
- Không expose endpoint public (admin only).

### 7.2 UI

- Card mới trong tab `radar-config`: “Độ tin cậy prediction (NH-03B)” (read-only), **bên dưới** card NH-03A. Không sửa NH-03A.
- Nút 7/30/90 ngày; cảnh báo capped reuse.
- Hiển thị directional win rate với nhãn “directional (không xét entry)”.
- Hiển thị latency excess delay + overdue pending.
- Hiển thị pseudo-replication ratio + sensitivity theo G (counts).
- Hiển thị directional vs entry-aware với population note.
- Không hiển thị BUY/SELL, không nút hành động.

### 7.3 Auth

- Middleware AUTH-01 chặn `/api/admin/*` bằng admin session, fail-closed. Route không bypass.

## 8. Danh sách file dự kiến (chỉ khi được duyệt implement)

| File | Mục đích |
| --- | --- |
| `src/lib/market/accuracy-consistency.ts` (mới) | Logic thuần: định nghĩa metric, type, hằng số, helper (excess delay, late bucket, ratio). |
| `src/lib/market/accuracy-consistency-read.ts` (mới) | SQL read-only trên `radar_bias_log` + `radar_bias_outcome`. |
| `src/app/api/admin/radar/accuracy-consistency/route.ts` (mới) | GET endpoint. |
| `src/components/admin/RadarAccuracyConsistencyCard.tsx` (mới) | Card read-only. |
| `src/components/admin/RadarConfigSection.tsx` (sửa) | Render card mới. |
| `src/lib/market/__tests__/accuracy-consistency.test.ts` (mới) | Unit logic thuần. |
| `src/lib/market/__tests__/accuracy-consistency-read-postgres.test.ts` (mới) | PGlite. |
| `src/app/api/admin/radar/accuracy-consistency/__tests__/route.test.ts` (mới) | Route + middleware. |
| `src/components/admin/__tests__/radar-config-section.test.tsx` (sửa) | Mock nhánh mới. |
| `docs/NH-03B_ACCURACY_CONSISTENCY_DESIGN_REVIEW.md` (file này) | Thiết kế. |

**Không sửa:** `scoring.ts`, `ledger.ts`, `bias-log.ts` write-path, NH-03A files, schema/migration, middleware, alert/counterForecast, backtest read-path.

## 9. Giới hạn và những việc không làm trong NH-03B

- Không tối ưu scoring, không đổi bias, không điều chỉnh threshold.
- Không biến Radar thành BUY/SELL.
- Không migration/schema change (Hướng B để task riêng nếu cần).
- Không recompute outcome.
- Không retention/pagination mới (NH-03C).
- Không Wilson CI cho claim chính.
- Không tính prediction accuracy theo episode như quan sát độc lập.
- Không claim lợi nhuận giao dịch.
- Không sửa NH-03A.

## 10. Tiêu chí nghiệm thu thiết kế (để Architect duyệt implement)

1. Tài liệu này (bản revised) được Architect review và duyệt (hoặc sửa).
2. Câu hỏi nghiên cứu §3.1/§4.1/§5.1/§6.2 được Architect chấp nhận.
3. Metric definitions được Architect chấp nhận (đặc biệt directional vs entry-aware, population note).
4. SQL pseudocode được Architect chấp nhận (hoặc điều chỉnh).
5. API/UI contract được Architect chấp nhận.
6. Danh sách file + “không sửa” được Architect chấp nhận.
7. Chỉ sau đó mới giao agent implement; implement phải tuân thủ NH-03A conventions (max 500.000 row, capped flags, PGlite tests, route + middleware tests).

## 11. Câu hỏi mở còn lại cho Architect

1. Late thresholds 1h/6h/24h excess delay có phù hợp để báo cáo sensitivity không?
2. Có cần báo cáo directional win rate theo `engine_version` không, hay chỉ latest engine? (đã duyệt có, nhưng phạm vi).
3. Có cần tách regime (risk-on/off) trong 03B-1, hay để NH-03C? (đã duyệt có).
4. Rate limit / caching cho endpoint mới: chưa thêm cơ chế mới; đo hiệu năng trước.
5. Có chấp nhận thêm card UI mới, hay gộp vào card NH-03A? (đã duyệt card mới).

## 12. Changelog các điểm đã sửa (theo phản biện Architect)

1. **03B-3:** Bỏ hoàn toàn `episode_level_win_rate`, `sensitivity_range` của win rate và mọi episode accuracy. Chỉ giữ snapshot/episode counts, `episode_to_snapshot_ratio`, `dominant_stream_share`, gap distribution và episode sensitivity theo G. Episode không coi là quan sát độc lập.
2. **03B-2:** Tách rõ RECORDED_UNVERIFIED (latency = logged_at → computed_at), INCOMPLETE (thời gian đến lần ghi nhận incomplete, không gọi là successful outcome latency), PENDING đã trưởng thành (`overdue_pending_seconds = asOf - (logged_at + horizon)`), IMMATURE (chưa đo late outcome). Không gộp vào một latency metric.
3. SQL scheduler gap → đổi thành "outcome recording activity by day", giữ daily outcome count, first/last computed. Không suy ra downtime khi chưa có scheduler run log độc lập.
4. **03B-1:** Ghi rõ directional win rate là snapshot-weighted descriptive metric, không phải independent prediction accuracy. Không Wilson CI, không profitability claim. Làm rõ population của `avg_return_pct` và `directional_win_rate`, đặc biệt với neutral.
5. **03B-4:** Chốt Hướng A. Hai nguồn directional và entry-aware trình bày riêng, không join gần đúng, không tính delta/claim so sánh trực tiếp trên cùng population. Hướng B và migration nằm ngoài scope. Xác minh field/rule thực tế của track record (§2.2) trước khi mô tả contract.
6. Giữ breakdown riêng theo `engine_version` và `regime`, có `n` và nhóm unknown/null; không suy luận causal engine performance.
7. Late thresholds 1h/6h/24h chỉ là sensitivity buckets, không chọn threshold vận hành. Ghi chú ảnh hưởng candle alignment.
8. Giữ API endpoint và card mới riêng bên dưới NH-03A. Không sửa NH-03A.
9. Giữ nguyên giới hạn 500.000 row, stable ordering (logged_at, id), boundary row, rowsTotal/rowsScanned/capped và cùng một selected set cho tất cả metric.
10. Cập nhật SQL pseudocode, API/UI contract, acceptance criteria và danh sách file tương ứng.
11. HIGH-01: Bỏ câu hỏi đếm snapshot không có entry zone. Entry-aware metrics chỉ mô tả population track record. API làm rõ trả summary thực tế (reuse read model) hay reference/link. `entryFilled=null` là unknown. Phân biệt `backtestExitR` (gross) với `exitRNet` (computed qua `computeNetR`). Không join gần đúng, không delta hai population.
12. HIGH-02: Bổ sung selected-set algorithm dùng chung (rowsTotal, chọn tối đa 500.000 row theo (logged_at DESC, id DESC), boundary row per (symbol, side), selected_log_rows, báo cáo rowsTotal/rowsScanned/capped/boundaryRows). Boundary rows không tính vào snapshot count.
13. MEDIUM-03: Đổi tên hiển thị `effective_n_ratio` → `episode_to_snapshot_ratio` (hoặc `episode_compression_ratio`), ghi rõ chỉ là tỷ lệ cấu trúc, không phải effective sample size.
14. MEDIUM-04: Thêm `n_with_close`, `n_directional`, `wins`; UI/API làm rõ mẫu số riêng của `avg_return_pct` và `directional_win_rate`.

Không sửa source code, schema, migration, DB, scoring, outcome formula, alert, backtest hoặc middleware. Không implement, không deploy.
