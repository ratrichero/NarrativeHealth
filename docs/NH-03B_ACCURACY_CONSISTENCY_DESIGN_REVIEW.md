# NH-03B — Accuracy & Consistency Design Review

- Ngày: 2026-12-25
- Trạng thái: **Design review — chờ Architect phản biện/duyệt** (chưa triển khai, chưa giao agent implement)
- Vai trò: Planner/Architect = người dùng; Coding Agent = Buffy
- Phạm vi: đo lường và đánh giá độ tin cậy của prediction trên `radar_bias_log` + `radar_bias_outcome` (và các nguồn liên quan). **Không** tối ưu scoring, không đổi bias, không điều chỉnh threshold, không biến Radar thành hệ thống BUY/SELL.
- Tiền đề: NH-03A đã CLOSED (commit `c94cfe9`, VPS verified). NH-03B **thiết kế trước**, chỉ đo lường.

## 0. Cách đọc tài liệu

- §1 nguyên tắc và ràng buộc.
- §2 nguồn dữ liệu.
- §3–§6 bốn phần NH-03B (03B-1 … 03B-4), mỗi phần có: câu hỏi nghiên cứu, định nghĩa metric, SQL pseudocode, rủi ro.
- §7 API/UI contract đề xuất.
- §8 danh sách file dự kiến.
- §9 giới hạn và những việc không làm.
- §10 tiêu chí nghiệm thu thiết kế.
- §11 câu hỏi mở cho Architect.

## 1. Nguyên tắc và ràng buộc

1. **Measurement only.** Không sửa `scoring.ts`, công thức outcome trong `ledger.ts`/`bias-log.ts`, bias/score/threshold/prediction logic, P3–P6, backtest read-path, alert suppression/counterForecast, schema/migration/retention, middleware.
2. **Read-only.** Chỉ SELECT trên bảng hiện có. Không ghi DB, không recompute outcome.
3. **Không Wilson CI cho claim chính.** Quan sát tương quan (snapshot lặp) làm Wilson CI sai lệch. Báo cáo số đếm + tỷ lệ thô; nếu dùng CI phải cluster-robust/episode-level và ghi rõ.
4. **Latency = `logged_at` → `computed_at`**, bao gồm horizon. Không gọi là thời gian xử lý thuần.
5. **Outcome status giữ nguyên:** IMMATURE / PENDING / RECORDED_UNVERIFIED / INCOMPLETE; ERROR không gán cho row nào.
6. **Snapshot ≠ prediction độc lập.** Episode là độ nhạy, không phải quan sát độc lập.
7. **Directional win ≠ entry-aware win.** `side` là universe (gainer/loser/unusual), không phải hướng dự đoán.
8. **RECORDED_UNVERIFIED chưa chứng minh cửa sổ nến đầy đủ.**
9. **Chưa được duyệt:** NH-03C, Wilson CI vận hành, outcome recompute, retention, migration.

## 2. Nguồn dữ liệu

### 2.1 Bảng chính

- `radar_bias_log` (migration 0037): `id, logged_at, symbol, side, price, bias, prev_bias, bias_changed, score, entry_quality, composite, cluster*, btc_price, regime, engine_version, invalidation_price, …` (feature đầu vào).
- `radar_bias_outcome` (migration 0037): `id, log_id, horizon, computed_at, close_pct, btc_return_pct, relative_pct, mfe_pct, mae_pct, win, atr_multiple, invalidation_hit`. Unique `(log_id, horizon)`.

### 2.2 Nguồn liên quan (chỉ đọc, không join bắt buộc)

- Track record settled picks (`backtest`): population có setup (entry zone, TP/SL). Dùng cho 03B-4.
- `radar_cluster_alert_log` + outcome: alert-level precision. Ngoài phạm vi NH-03B trừ khi cần đối chiếu.

### 2.3 Trường hợp dùng làm “hướng dự đoán”

- `bias` ∈ {continuation, flush-bounce, breakout, accumulation, exhaustion, breakdown, neutral?}. Bullish: continuation/flush-bounce/breakout/accumulation. Bearish: exhaustion/breakdown. Neutral: không có win directional (chỉ lưu tham chiếu).
- `win` trong outcome = đúng chiều bias (price up cho bullish, price down cho bearish) — directional, không xét entry.
- `side` ∈ {gainer, loser, unusual} = universe tab, không phải hướng.

## 3. 03B-1 — Directional accuracy theo horizon và bias

### 3.1 Câu hỏi nghiên cứu

1. Tỷ lệ directional win của từng bias theo từng horizon là bao nhiêu?
2. Bias nào có win rate cao/thấp; có bias nào “luôn đúng chiều” nhưng biên độ nhỏ?
3. Có khác biệt giữa các universe (side gainer/loser/unusual) không?
4. `engine_version` khác nhau có cho kết quả khác không (so engine cũ/mới)?
5. `regime` (risk-on/off) có điều chỉnh win rate không?
6. Neutral có nên được loại khỏi hit rate không? (đã làm trong ledger; giữ nhất quán).

### 3.2 Định nghĩa metric

- `directional_win_rate(horizon, bias)` = `count(win = true) / count(win is not null)` trong nhóm `(horizon, bias)`, chỉ trên row có outcome với `close_pct` khác null và `win` không null.
- `directional_n` = số outcome hợp lệ trong nhóm.
- `avg_return_pct`, `avg_relative_pct` (vs BTC), `avg_mfe_pct`, `avg_mae_pct` theo nhóm.
- `win_rate_by_side` = cùng metric nhưng nhóm thêm `side`.
- `win_rate_by_regime` = nhóm thêm `regime`.
- `win_rate_by_engine` = nhóm thêm `engine_version`.
- **Không** gọi là “accuracy” tuyệt đối; gọi là “directional win rate” và ghi rõ directional ≠ entry-aware.

### 3.3 SQL pseudocode

```sql
-- Directional win rate theo horizon × bias (chỉ row có outcome hợp lệ)
SELECT o.horizon,
       l.bias,
       count(*) FILTER (WHERE o.win IS NOT NULL) AS n_directional,
       count(*) FILTER (WHERE o.win = true) AS wins,
       round(100.0 * count(*) FILTER (WHERE o.win = true)
             / nullif(count(*) FILTER (WHERE o.win IS NOT NULL), 0), 2) AS win_rate_pct,
       avg(o.close_pct) AS avg_return_pct,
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

### 3.4 Rủi ro / lưu ý

- Outcome win là directional, không xét entry → không thay thế entry-aware.
- Population `radar_bias_log` = mọi snapshot (kể cả lặp) → pseudo-replication (xem 03B-3).
- `close_pct` = close nến 1h gần mốc horizon → có thể lệch nếu cửa sổ nến thiếu (RECORDED_UNVERIFIED).
- Không dùng Wilson CI cho win rate claim; báo n + tỷ lệ thô + (tùy chọn) CI cluster-robust theo episode.

## 4. 03B-2 — Độ trễ outcome và ảnh hưởng outcome tính muộn

### 4.1 Câu hỏi nghiên cứu

1. Vì sao một số outcome chỉ được ghi nhận sau nhiều ngày?
2. Độ trễ tập trung ở horizon nào, bias nào, symbol nào?
3. Đây là backlog scheduler, lỗi lấy dữ liệu, hay đặc tính cơ chế?
4. Outcome tính muộn có làm sai lệch so sánh giữa các horizon không?
5. Có giai đoạn scheduler dừng (gap lớn trong `computed_at`) không?

### 4.2 Định nghĩa metric

- `latency_seconds` = `extract(epoch FROM (computed_at - logged_at))` (đã có NH-03A).
- `excess_delay_seconds` = `latency_seconds - horizon_hours * 3600` (phần vượt quá horizon). Nếu < 0 → bất thường (outcome ghi sớm hơn horizon).
- `late_outcome` = `excess_delay_seconds > threshold` (đề xuất threshold 1 giờ, 6 giờ, 24 giờ — báo cáo phân phối, không chốt).
- `late_rate(horizon)` = số outcome late / tổng outcome của horizon.
- `scheduler_gap`: khoảng cách giữa các `computed_at` liên tiếp (theo ngày) để phát hiện downtime.
- Breakdown: theo horizon, bias, side, symbol (top N symbol có latency cao), ngày.

### 4.3 SQL pseudocode

```sql
-- Excess delay theo horizon
SELECT o.horizon,
       count(*) AS n,
       min(o.computed_at - l.logged_at) AS min_latency,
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
GROUP BY o.horizon, h.hours
ORDER BY h.hours;
```

```sql
-- Top symbol có latency cao (theo horizon, median excess delay)
SELECT l.symbol, o.horizon, count(*) AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (o.computed_at - l.logged_at))) AS median_latency_s
FROM radar_bias_log l JOIN radar_bias_outcome o ON o.log_id = l.id
WHERE l.logged_at >= :since AND l.logged_at <= :until
GROUP BY l.symbol, o.horizon
HAVING count(*) >= :min_n
ORDER BY median_latency_s DESC
LIMIT :top_n;
```

```sql
-- Scheduler gap: khoảng cách giữa các computed_at liên tiếp theo ngày
SELECT date_trunc('day', computed_at) AS day,
       count(*) AS outcomes,
       min(computed_at) AS first_computed,
       max(computed_at) AS last_computed
FROM radar_bias_outcome
WHERE computed_at >= :since
GROUP BY 1 ORDER BY 1;
```

### 4.4 Rủi ro / lưu ý

- Latency gồm horizon; không nhầm với thời gian xử lý thuần.
- Outcome muộn có thể làm win rate của horizon dài bị lệch nếu scheduler backlog tập trung ở một giai đoạn (regime khác).
- Cần kiểm tra `computed_at` có bị null/không (default now) — không, luôn có.
- Không recompute; chỉ mô tả.

## 5. 03B-3 — Pseudo-replication, episode và độ nhạy theo gap

### 5.1 Câu hỏi nghiên cứu

1. Bao nhiêu snapshot là lặp lại cùng (symbol, side, bias) trong cửa sổ?
2. Effective sample size (số episode) nhỏ hơn số snapshot bao nhiêu?
3. Kết luận directional win rate có thay đổi khi gộp theo episode không?
4. Độ nhạy theo G (1h, 2h, 4h, 8h, 12h, 24h, 72h) lớn đến đâu?
5. Có symbol/side nào tạo ra phần lớn snapshot lặp (dominant stream) không?

### 5.2 Định nghĩa metric

- `snapshot_count` = số row trong cửa sổ (đã có).
- `episode_count(G)` = số episode theo G (đã có NH-03A).
- `effective_n_ratio` = `episode_count / snapshot_count` (theo G).
- `dominant_stream_share` = max count stream / tổng count.
- `episode_level_win_rate` = win rate tính trên episode (một outcome đại diện mỗi episode) — **chỉ mô tả**, ghi rõ episode không độc lập thống kê.
- `sensitivity_range` = khoảng win rate min–max qua các G.

### 5.3 SQL pseudocode

Tận dụng CTE episode đã có trong `prediction-quality-read.ts`. Thêm:

```sql
-- Episode-level directional win (một outcome đại diện mỗi episode)
-- Đại diện = row đầu tiên của episode (logged_at nhỏ nhất trong episode).
WITH ... (same episode CTE as NH-03A) ...
SELECT e.gap_hours,
       count(DISTINCT e.episode_no) AS episodes,
       count(*) FILTER (WHERE o.win = true) AS wins,
       ...
FROM episodes e
JOIN radar_bias_outcome o ON o.log_id = e.representative_log_id
GROUP BY e.gap_hours;
```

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

### 5.4 Rủi ro / lưu ý

- Episode ≠ quan sát độc lập; không dùng cho CI.
- G chưa chốt; báo cáo độ nhạy, không chọn G chính thức trong NH-03B (cần dữ liệu thêm + Architect duyệt).
- Representative outcome của episode có thể không đại diện (chọn row đầu) → ghi rõ.

## 6. 03B-4 — Directional outcome vs entry-aware outcome

### 6.1 Câu hỏi nghiên cứu

1. Directional win (giá đúng chiều bias) khác entry-aware win (entry khớp + TP trước SL) bao nhiêu?
2. Tỷ lệ entry fill là bao nhiêu; bao nhiêu snapshot không có entry zone?
3. Có bias nào directional win cao nhưng entry-aware win thấp không?
4. Giới hạn diễn giải: khi nào directional win không đủ để kết luận hiệu quả giao dịch?

### 6.2 Định nghĩa metric

- **Directional win**: `outcome.win` (đã có) — giá đi đúng chiều bias trong horizon.
- **Entry-aware win**: từ track record settled picks (population có setup): `entryFilled = true` và `firstEvent = 'tp'` trước `'sl'`, hoặc `win` theo TP/SL. Metric: fill rate, TP hit rate, SL hit rate, net R, MFE/MAE.
- **So sánh**: trên population chồng lấn (symbol + thời điểm gần nhất) so directional vs entry-aware; báo cáo độ lệch.

### 6.3 Ràng buộc dữ liệu (quan trọng)

- `radar_bias_log` **không** lưu setup (entry zone, TP, SL). Outcome của bias log chỉ directional.
- Entry-aware data nằm ở track record (GENUINE setups) — population khác (chỉ setup mạnh).
- Vì vậy 03B-4 **không thể** join trực tiếp trên cùng row. Đề xuất hai hướng, chờ Architect chọn:
  - **Hướng A (đọc riêng):** báo cáo directional (bias log) và entry-aware (track record) song song, ghi rõ population khác; không claim so sánh trực tiếp.
  - **Hướng B (mở rộng schema):** thêm cột setup vào `radar_bias_log` (entry_low/high, tp1, sl, setup_preset) + migration + recompute outcome entry-aware. Đây là thay đổi schema → **cần migration**, **không** làm trong NH-03B trừ khi Architect duyệt riêng (và nên là task riêng, không phải NH-03B).
- Đề xuất NH-03B dùng **Hướng A** (read-only, không migration). Hướng B ghi vào “out of scope / future”.

### 6.4 SQL pseudocode

```sql
-- Directional (đã có) — tóm tắt theo horizon
SELECT horizon, count(*) AS n, count(*) FILTER (WHERE win = true) AS wins
FROM radar_bias_outcome WHERE close_pct IS NOT NULL GROUP BY horizon;

-- Entry-aware: đọc từ track-record read model (không SQL trực tiếp ở đây);
-- endpoint NH-03B chỉ trả link/tham chiếu, không trộn population.
```

### 6.5 Rủi ro / lưu ý

- Không được đồng nhất directional win với lợi nhuận giao dịch.
- Không được suy ra entry-aware từ directional.
- Nếu sau này cần so sánh trực tiếp → cần Hướng B (migration riêng, duyệt riêng).

## 7. API/UI contract đề xuất

### 7.1 API

- Endpoint mới (đề xuất): `GET /api/admin/radar/accuracy-consistency?days=7|30|90` (admin, AUTH-01).
- Envelope: `{ success: true, data: AccuracyConsistencyPayload }` / `{ success: false, error }` + 500 khi lỗi.
- Payload đề xuất (đọc-only, tổng hợp):
  - `version`: `"accuracy-consistency-v1"` (hoặc v0 cho design).
  - `window`: reuse window shape từ NH-03A (days, since, until, rowsTotal, rowsScanned, capped, basis).
  - `directional`: `{ byHorizonBias: [...], byHorizonSide: [...], byHorizonRegime: [...], byHorizonEngine: [...] }`.
  - `latency`: reuse NH-03A + `excessDelay`, `lateCounts`, `topLateSymbols`.
  - `pseudoReplication`: `{ snapshots, episodesByG, dominantStreams, sensitivityRange }`.
  - `directionalVsEntryAware`: `{ directionalSummary, entryAwareReference, populationNote }`.
  - `definitions`, `limitations`.
- Không thêm param mới ngoài `days` (và test-only maxLogRows/maxDailySymbolRows như NH-03A).
- Không expose endpoint public (admin only).

### 7.2 UI

- Card mới trong tab `radar-config`: “Độ tin cậy prediction (NH-03B)” (read-only), bên dưới card NH-03A.
- Nút 7/30/90 ngày; cảnh báo capped reuse.
- Hiển thị directional win rate với nhãn “directional (không xét entry)”.
- Hiển thị latency excess delay.
- Hiển thị pseudo-replication ratio + sensitivity theo G.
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

1. Tài liệu này được Architect review và duyệt (hoặc sửa).
2. Câu hỏi nghiên cứu §3.1/§4.1/§5.1/§6.1 được Architect chấp nhận.
3. Metric definitions được Architect chấp nhận (đặc biệt directional vs entry-aware).
4. SQL pseudocode được Architect chấp nhận (hoặc điều chỉnh).
5. API/UI contract được Architect chấp nhận.
6. Danh sách file + “không sửa” được Architect chấp nhận.
7. Chỉ sau đó mới giao agent implement; implement phải tuân thủ NH-03A conventions (max 500.000 row, capped flags, PGlite tests, route + middleware tests).

## 11. Câu hỏi mở cho Architect

1. 03B-4 dùng Hướng A (read-only, không migration) hay Hướng B (migration thêm setup vào bias log)?
2. Threshold “late outcome” (1h/6h/24h excess delay) có phù hợp không, hay cần ngưỡng khác?
3. Có cần báo cáo directional win rate theo `engine_version` không, hay chỉ latest engine?
4. Có cần tách regime (risk-on/off) trong 03B-1, hay để NH-03C?
5. Có chấp nhận thêm card UI mới, hay gộp vào card NH-03A?
6. Có cần rate limit / caching cho endpoint mới không?

## 12. Lịch sử review

- 2026-12-25: bản đầu tiên do Coding Agent soạn theo yêu cầu Architect; chờ phản biện.
