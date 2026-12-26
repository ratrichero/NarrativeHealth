# NH-04 — Architecture & Module Boundaries: READ-ONLY Audit

- Ngày: 2026-12-26
- Trạng thái: **READ-ONLY AUDIT — chưa duyệt thay đổi code nào**
- Baseline: `d4f80b2` (sau khi đóng NH-03C Phase A + B)
- Phạm vi: `src/` (555 file code, ~118.700 dòng không tính test), `backend/` (~12.600 dòng Python), `scripts/`, tài liệu kiến trúc P3–P6 và `README.md`.
- Phương pháp: phân tích import tĩnh (relative + alias `@/`), dựng đồ thị phụ thuộc theo file và theo module, tìm SCC/chu trình (phân biệt runtime và type-only), đo kích thước file/module, đối chiếu với tài liệu freeze của P3/P4/P5/P6. Không chạy migration, không gọi API, không sửa code, không chạy test (audit tĩnh).
- Không nằm trong phạm vi: refactor, đổi schema, đổi hành vi runtime, đề xuất microservices.

## 0. Cách đọc

- §1 Kết luận nhanh.
- §2 Bản đồ kiến trúc hiện tại.
- §3 Ranh giới đang ĐÚNG (không nên sửa).
- §4 Phát hiện (F-01…F-12), mỗi phát hiện gồm dẫn chứng, rủi ro, đề xuất.
- §5 Vấn đề chủ yếu mang tính thẩm mỹ / dọn dẹp.
- §6 Thứ tự xử lý đề xuất.
- §7 Không đề xuất làm.
- §8 Câu hỏi mở cho Architect.

## 1. Kết luận nhanh

1. **Monolith module hóa, không có vi phạm ranh giới P4/P5/P6 về mặt import.**
   P4 không import kernel P3 (chỉ đọc qua read-service, đúng P4 Master §7). P5 chỉ import P4 qua `p4/service` + `p4/types`. P6 không import P4/P5. Client component chỉ import **type** từ P4/P5/P6.
2. **Không có chu trình runtime ở tầng file trong `src/lib`.** Các chu trình tìm thấy đều ở tầng module (import qua lại giữa các thư mục), hoặc là cạnh type-only. Ngoại lệ runtime duy nhất: một vòng 2 component UI nhỏ (`P3IntelligencePanel` ↔ `P3HistoricalTrend`).
3. **Ba điểm lệch ranh giới thực tế, không phải thẩm mỹ:**
   - **F-01:** P6 có feature engine riêng (`src/lib/p6/feature/`) nhưng **không có caller production**; refresh vẫn dùng engine legacy `src/lib/features/engine.ts`. Tài liệu P6-FINAL nói pipeline P6 đã nối end-to-end.
   - **F-02:** Ba đường refresh (`/api/refresh`, `/api/refresh/coin/[id]`, `/api/refresh/narrative/[id]`) chạy các bước P6 khác nhau. Chỉ đường chính gọi `runP6DownstreamPipeline()`.
   - **F-04:** Kernel momentum của P3 nằm trong `lib/services/momentum.service.ts`; `lib/p3` re-export service đó, service lại import nội bộ `lib/p3` → chu trình module P3 ↔ services.
4. **Nợ coupling lớn nhất là tầng legacy (market/catalyst/collectors/services/chat/radar/square/telegram/stats/backtest)** và **52/130 API route truy cập DB trực tiếp**. Đây là rủi ro lan truyền khi sửa, không phải lỗi đang chạy.
5. **Không thấy lý do refactor diện rộng.** Đề xuất xử lý theo bước: xác minh/quyết định F-01, F-02 trước (chi phí nhỏ, giá trị cao); các mục còn lại chỉ sửa khi công việc chạm tới module đó.

## 2. Bản đồ kiến trúc hiện tại

### 2.1 Thành phần chính

| Khối | Vị trí | Quy mô (file / LOC) | Vai trò |
| --- | --- | --- | --- |
| API HTTP | `src/app/api/**/route.ts` | 130 route / ~14.300 LOC | 130 handler Next.js; 52 file import `@/db` trực tiếp |
| UI | `src/app/**` (page/tsx), `src/components` | ~11.500 + ~11.500 LOC | Server + client component; gọi API nội bộ bằng `fetch` |
| Radar / market | `src/lib/market` | 35 file / 14.541 LOC | Tín hiệu radar, alert, ledger, bias, backtest read, track-record radar, brief, cluster |
| P6 | `src/lib/p6` | 69 file / 12.128 LOC | Quality → feature → snapshot → regime → warning → aggregation → presentation → historical |
| P5 | `src/lib/p5` | 28 file / 5.711 LOC | Action decision, policy, safety, explanation, replay, read |
| P4 | `src/lib/p4` | 17 file / 5.040 LOC | Decision support (đọc P3 read-service + P2 evidence, derive-on-read) |
| P3 | `src/lib/p3` | 23 file / 4.714 LOC | Intelligence kernel, orchestrator, persistence |
| Backtest | `src/lib/backtest` | 16 file / 4.678 LOC | Picks, horizon result, track-record công khai, settlement/digest, snapshot |
| Legacy services | `src/lib/services` | 14 file / ~3.700 LOC | Momentum, indicator, rule engine/version, event-risk, alert, snapshot, P3 read-service |
| Square | `src/lib/square` | 12 file / 5.535 LOC | Opportunity engine, content generation, publisher |
| LLM / chat | `src/lib/llm`, `src/lib/chat` | 19 + 8 file | Provider pool, chat tool, fallback |
| Catalyst / collectors | `src/lib/catalyst`, `src/lib/collectors` | 17 + 3 file | Announcements, unlock, calendar, metrics; Binance/CoinGecko fetchers |
| DB | `src/db` | 2 file / 2.150 LOC | `schema.ts` (2.108 dòng) + client Drizzle |
| FastAPI backend | `backend/` | ~12.600 LOC Python | APScheduler (1496 dòng), CRUD API cũ, `/api/compute/coin-analysis` |

### 2.2 Luồng runtime chính

```
FastAPI APScheduler ──(POST nội bộ)──► Next /api/refresh, /api/events/sync-unlocks,
                                       /api/track-record/snapshots, /api/market/radar/outbox
Next /api/refresh ──► lib/refresh/steps + lib/services/* + lib/features (legacy)
                  ──► P6 hooks: coin-processor → quality batch → snapshot → runP6DownstreamPipeline
                  ──► P3 post-refresh, P5 producer, Square pipeline, settlement
Trình duyệt ──► Next /api/* (DB trực tiếp hoặc lib/*)
Chat tool ──► FastAPI /api/compute/coin-analysis (fallback TS khi FastAPI lỗi)
Watchdog / deploy ──► Next /api/health, FastAPI /api/health
```

### 2.3 Đồ thị module (chỉ cạnh runtime giữa các module chính)

- `app/api` → `src/db` (103 import), `lib/auth` (46), `lib/market` (41), `lib/services` (34), `lib/env` (34), `lib/p6` (21 runtime/14), `lib/backtest` (16), `lib/llm` (15), `lib/catalyst` (15), `lib/collectors` (13), `lib/admin` (12), `lib/square` (7), `lib/p5` (3), `lib/p4` (1), `lib/p3` (2).
- `lib/p6` → `src/db` (28), `lib/services` (4), `lib/features` (2), `lib/backtest` (1), `lib/market` (1), `lib/collectors` (1).
- `lib/p4` → `lib/services` (7, chỉ read-service P3 + event-risk), `src/db` (4, chỉ đọc evidence P2 trong assembler + loader cho validation), `lib/types` (type-only 19).
- `lib/p5` → `lib/p4` (2 runtime, `p4/service` + `p4/types`), `src/db` (2, replay artifact store).
- `lib/p3` → `src/db` (15), `lib/services` (2 runtime: `momentum.service`).
- `lib/services` → `lib/p3` (4 runtime), `src/db` (27).
- `lib/market` → `lib/catalyst` (6), `lib/collectors` (4), `lib/stats` (4), `lib/services` (2), `lib/chat` (1), `lib/radar` (1), `src/db` (23).
- `lib/backtest` → `lib/services` (3), `lib/stats` (2), `lib/market` (1), `src/db` (10).

### 2.4 Chu trình

- **Runtime, tầng module (3 nhóm SCC):**
  1. `lib/p3 ↔ lib/services` (F-04).
  2. `lib/auth ↔ lib/env` (F-07).
  3. Nhóm legacy 9 module: `lib/backtest, lib/catalyst, lib/chat, lib/collectors, lib/market, lib/radar, lib/square, lib/stats, lib/telegram` (F-06).
- **Runtime, tầng file trong `src/lib`:** không có. Vòng duy nhất nằm ở UI: `src/components/P3IntelligencePanel.tsx ↔ src/components/P3HistoricalTrend.tsx` (F-12).
- **Chỉ type-only (không tạo phụ thuộc runtime):** `lib/catalyst/health ↔ sync`, nhóm 8 file `lib/market/*` (alerts, bias-log, cluster-*, demo, fast-lane, ledger, radar), `lib/types ↔ lib/p3`, `lib/p4 ↔ lib/types`, client component → P4/P5/P6 types.

## 3. Ranh giới đang ĐÚNG (không nên sửa)

| Kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| P4 không import kernel P3 | ĐÚNG | `lib/p4/assembler.ts` chỉ import `services/p3-intelligence*.service` + `services/event-risk.service`; không có `@/lib/p3/*` trong code production (chỉ fixture test). Đúng P4 Master §7. |
| P5 chỉ đi qua bề mặt P4 | ĐÚNG | `p5/read/action-read.service.ts` → `p4/service`, `p4/types`; `p5/types.ts`, `p5/policy/types.ts`, `p5/integration/p5-runtime-adapter.ts` → `p4/types`. |
| P6 độc lập P4/P5 | ĐÚNG | Không có import nào từ `lib/p6` tới `lib/p4` hoặc `lib/p5`. `runP6DownstreamPipeline` không chứa decision/action semantics. |
| Client component không kéo server code P4/P5/P6 | ĐÚNG | 4 component (`P6IntelligencePanel`, `P4DecisionSupportPanel`, `P5ActionDecisionPanel`, `PhaseWorkflow`) chỉ import `type`; `P6IntelligencePanel` lấy dữ liệu qua API `/api/p6/*`. |
| P4 đọc bảng P2 trực tiếp | Chấp nhận được | `assembler.ts` đọc `coinNarratives`, `eventRisks` (P2 evidence — P4 Master §7 cho phép "P2 secondary evidence"). `p4/validation/loaders.ts` đọc bảng P3 nhưng **không được dùng trong production read path** (chỉ validation). |
| P5 ghi replay artifact | Chấp nhận được | `p5/replay/production.ts`, `pg-artifact-store.ts` là persistence của replay; không phải decision read path. |
| P6 truy cập DB trực tiếp | Đúng thiết kế | Các file `persistence.ts`/`service.ts` trong từng submodule P6 là persistence boundary. |
| Tên "track-record" trùng ở 2 nơi | Không phải trùng lặp | `lib/backtest/track-record.ts` = thống kê pick công khai; `lib/market/track-record.ts` = cohort tín hiệu radar. Hai domain khác nhau. |
| Không có chu trình runtime trong `src/lib` | ĐÚNG | Duyệt SCC trên đồ thị import runtime (bỏ type-only) → rỗng. |

## 4. Phát hiện

Mức rủi ro: **Cao / Trung bình / Thấp** (rủi ro thực tế cho đúng dữ liệu/vận hành, không phải độ xấu sơ đồ).

### F-01 · P6 feature engine không được nối vào production; refresh vẫn dùng engine legacy — Trung bình–Cao

- **Dẫn chứng:**
  - `runP6FeatureEngine` (`src/lib/p6/feature/engine.ts:386`) chỉ xuất hiện trong chính file này và `src/lib/p6/feature/__tests__/engine.test.ts`.
  - `persistP6Feature`/`readP6Feature` (`src/lib/p6/feature/persistence.ts`) không có consumer ngoài `src/lib/p6/feature/`.
  - Refresh production dùng `runFeatureEngine` legacy: `src/app/api/refresh/route.ts:37`, `src/lib/p6/refresh/coin-processor.ts:29,445`, `src/app/api/refresh/coin/[id]/route.ts:26`, `src/app/api/refresh/narrative/[id]/route.ts:29`.
  - Tài liệu `docs/P6_Upgrade/P6-FINAL_BASELINE_FREEZE_AND_HANDOFF.md` khẳng định pipeline P6 đã nối end-to-end (P6-02 derived feature).
- **Rủi ro thực tế:** tồn tại hai bộ tính feature với ngữ nghĩa có thể khác nhau (legacy `lib/features` vs P6 `lib/p6/feature`). P6 snapshot/regime/warning/presentation đọc dữ liệu nào là do refresh legacy ghi; nếu một thay đổi sau này sửa `lib/features` hoặc bật P6 feature mà không đối chiếu, kết quả P4/P6 có thể lệch. Tài liệu freeze đang nói khác code → quyết định kiến trúc dựa trên tài liệu sẽ sai.
- **Đề xuất:** task xác minh riêng (read-only): kiểm tra bảng `p6_feature*`/cột `feature_version_id` trên production có dữ liệu không, và P6 snapshot hiện lấy feature từ đâu. Sau đó Architect chọn: (a) nối P6 feature engine vào refresh (thay legacy) — cần đối chiếu số liệu + test; hoặc (b) ghi rõ trong tài liệu P6 rằng P6-02 engine là nền dự phòng/chưa kích hoạt và đánh dấu dead code có chủ đích. Không tự động xóa hoặc nối trong NH-04.

### F-02 · Ba đường refresh chạy các bước P6 khác nhau — Trung bình

- **Dẫn chứng:**
  - `src/app/api/refresh/route.ts`: quality batch hook, `processSingleCoin` (P6 refresh), `runSnapshotGeneration`, rồi `runP6DownstreamPipeline()` (regime → warning → aggregation, dòng ~657).
  - `src/app/api/refresh/coin/[id]/route.ts`: có quality hook đơn (`evaluateKlineObservationQuality`, dòng 28) và `runSnapshotGeneration` (dòng 722), **không** gọi `runP6DownstreamPipeline`.
  - `src/app/api/refresh/narrative/[id]/route.ts`: không import module P6 nào; chỉ chạy legacy `runFeatureEngine` (dòng 29, 553).
  - `runP6DownstreamPipeline` chỉ có một caller production: `/api/refresh`.
- **Rủi ro thực tế:** refresh thủ công theo coin/narrative có thể tạo snapshot P6 mới nhưng không cập nhật regime/warning/summary cho tới lượt refresh toàn cục kế tiếp; riêng narrative refresh không ghi quality/snapshot P6. Nếu đây là chủ ý ("refresh lẻ chỉ cập nhật legacy, P6 chờ chu kỳ chính") thì cần ghi rõ; nếu không, đây là độ lệch dữ liệu giữa hai đường đọc. Chưa có bằng chứng lỗi dữ liệu production trong audit này.
- **Đề xuất:** xác nhận ý định. Nếu cần đồng nhất: gom trình tự refresh vào `src/lib/refresh/steps/` (đã có sẵn một phần: `coin-processing.ts`, `snapshot.ts`, `post-refresh.ts`, `finalize.ts`) và cho mọi route gọi cùng một hàm orchestration; giữ route chỉ đọc request + trả response. Chi phí trung bình, rủi ro hồi quy trung bình (cần test tuyến tính), không làm ngay trong NH-04.

### F-03 · P6 refresh phụ thuộc ngược vào legacy services/backtest — Trung bình (coupling)

- **Dẫn chứng:**
  - `src/lib/p6/refresh/coin-processor.ts` import `lib/services/indicator.service`, `rule-engine.service`, `rule-version.service`, `event-risk.service`, `lib/features/engine`, `lib/market/market-cap`, `lib/collectors/binance`.
  - `src/lib/p6/refresh/persist-top-picks.ts` import `isSameSetupEpisode` từ `lib/backtest/engine`.
- **Rủi ro thực tế:** "P6" trên thực tế được gắn vào pipeline legacy chứ không phải ranh giới độc lập. Thay đổi ở rule engine, indicator, market-cap hay backtest engine có thể đổi kết quả P6 mà không có cảnh báo ở biên module. Đây có thể là kiến trúc "strangler" có chủ đích (PD-7: build new alongside legacy) — cần ghi nhận, không sửa bây giờ.
- **Đề xuất:** ghi rõ trong tài liệu P6 "refresh adapter dùng legacy services" và khi sửa các service đó phải chạy test P6 tương ứng. Không tách ngay.

### F-04 · Chu trình module P3 ↔ services; kernel momentum nằm ở `lib/services` — Trung bình

- **Dẫn chứng:** `src/lib/p3/index.ts` re-export `momentumService`, `calculateP3Momentum*` từ `@/lib/services/momentum.service`; `src/lib/p3/orchestrator.ts` import `calculateP3MomentumResult` từ service. Ngược lại `src/lib/services/momentum.service.ts` import `@/lib/p3/availability`, `context`, `windows`, `persistence`. AD-003 ghi "P3 Momentum is owned by the existing MomentumService".
- **Rủi ro thực tế:** P3 là layer đóng băng (P4/P5 dựa vào contract P3). Vì kernel momentum nằm trong services legacy, một thay đổi service có mục đích cho dashboard legacy (momentum narrative, saveMomentum) có thể chạm code P3. Không thể cưỡng chế "P3 chỉ phụ thuộc nội bộ P3". Không có lỗi runtime hiện tại (không có chu trình file).
- **Đề xuất:** không làm bây giờ. Nếu có task chạm momentum/P3: tách phần tính P3 (`calculateWindowMomentum`, `calculateP3Momentum*`, `calculateAcceleration`, `classifyAcceleration`) sang `src/lib/p3/momentum.ts`, để `momentum.service.ts` re-export lại cho tương thích legacy. Chi phí trung bình, cần toàn bộ test P3 + P4 regression xanh.

### F-05 · API route truy cập DB trực tiếp; route lớn chứa logic nghiệp vụ — Trung bình

- **Dẫn chứng:** 52/130 file `route.ts` import `@/db`; 51 import `@/db/schema`; 10 dùng raw SQL `sql\``. Route lớn: `refresh/route.ts` 848 dòng, `refresh/coin/[id]/route.ts` 807, `refresh/narrative/[id]/route.ts` 739, `dashboard/top-recommendations/route.ts` 576, `admin/p6-data-06d-verify/route.ts` 416, `coins/[id]/route.ts` 401, `narratives/[id]/route.ts` 380, `admin/backtest/setup-performance/route.ts` 248.
- **Rủi ro thực tế:** thay đổi schema lan ra nhiều route; handler khó test không cần DB; logic nghiệp vụ (tính toán, tổng hợp) bị trộn với xác thực HTTP. Không phải lỗi đang chạy, nhưng làm phạm vi ảnh hưởng của mỗi thay đổi lớn hơn cần thiết và dễ tạo độ lệch giữa các route cùng domain (xem F-02).
- **Đề xuất:** không refactor hàng loạt. Đặt quy tắc từ nay: route mới hoặc route được sửa thì đưa query/logic vào `src/lib/<domain>`; route chỉ auth + parse + gọi service + trả response. Ưu tiên `admin/backtest/setup-performance` khi có task backtest kế tiếp, và 3 route refresh theo F-02.

### F-06 · Cụm legacy 9 module phụ thuộc chéo ở tầng module — Trung bình (coupling)

- **Dẫn chứng (cạnh runtime đưa vào chu trình):** `lib/market → catalyst` (6: alerts, demo, radar, track-record), `market → collectors` (4: bias-log, cluster-alert-outcome, radar, track-record), `market → stats` (4), `market ⇄ services` (alert-outbox, alerts; env guard-alerts), `catalyst → market` (demo-coverage), `catalyst → services` (health), `catalyst ⇄ square` (summarize / collector), `chat → market + collectors` (tools), `telegram → chat + services` (admin-bot-database), `backtest → services` (digest, health, snapshot-anchor), `backtest → market` (track-record-read → universe), `stats ⇄ backtest` (bootstrap/profitFactor), `radar → services + telegram` (bot), `env → services` (guard-alerts).
- **Rủi ro thực tế:** không có chu trình runtime tầng file nên không có lỗi nạp module; rủi ro là "thay một chỗ, vỡ nhiều chỗ" và khó test cô lập từng domain. Đây là cấu trúc của một monolith thiên về tính năng, không phải lỗi cần sửa ngay.
- **Đề xuất:** không tách module lớn. Khi sửa một trong các module này, ghi nhận và cắt dần cạnh không cần thiết (ví dụ tách helper alert/ledger dùng chung ra module trung lập nếu nhiều lần phải sửa). Không đặt mục tiêu "hết chu trình".

### F-07 · Chu trình nhỏ `lib/auth ↔ lib/env` — Thấp

- **Dẫn chứng:** `src/lib/auth/guard.ts` → `@/lib/env/route-guard`; `src/lib/env/scheduler-token.ts` → `@/lib/auth/session`, `@/lib/auth/guard`.
- **Rủi ro thực tế:** thấp; hai module nhỏ, đều là kiểm tra request/session. Không ảnh hưởng dữ liệu.
- **Đề xuất:** khi có task về auth/env, chuyển `scheduler-token` sang `lib/auth` (hoặc `lib/http`) để env chỉ chứa đọc cấu hình. Chi phí nhỏ. Không ưu tiên.

### F-08 · `lib/market` quá tải trách nhiệm — Thấp–Trung bình

- **Dẫn chứng:** 35 file / 14.541 LOC; chứa ít nhất 5 nhóm trách nhiệm: (1) tín hiệu/ledger/bias radar (`radar.ts` 1.469, `ledger.ts` 795, `bias-*`, `scoring.ts`, `cluster*.ts`, `fast-lane.ts`), (2) alert + outbox (`alerts.ts` 2.511, `alert-outbox.ts`, `alert-stats.ts`, `alert-precision.ts`, `rate-limit.ts`), (3) backtest/read path (`radar-backtest*.ts`, `accuracy-consistency*.ts`, `prediction-quality*.ts`), (4) track-record radar + snapshot (`track-record.ts`, `promise-cache.ts`), (5) brief/liquidity/setup/universe/demo/metrics. `alerts.ts` import 8 module ngoài (catalyst, chat, collectors, radar, services, stats…).
- **Rủi ro thực tế:** phạm vi ảnh hưởng lớn khi sửa alert/radar; đặt tên "market" không còn mô tả nội dung. Không phải lỗi chức năng.
- **Đề xuất:** chỉ tách theo nhóm con khi có task chạm vào (ví dụ tách `alerts/` khi sửa alert; `backtest/` khi sửa backtest radar). Không tách cơ học 35 file vì rủi ro hồi quy cao và lợi ích chưa tương xứng.

### F-09 · FastAPI còn bề mặt CRUD legacy trùng với Next API — Thấp (nợ dọn dẹp)

- **Dẫn chứng:** `backend/main.py` gắn 8 router với `X-Scheduler-Token`. Frontend không gọi FastAPI trực tiếp (grep toàn `src/` chỉ có `src/lib/chat/tools.ts:401` gọi `/api/compute/coin-analysis`, và `scripts/ops-watchdog.ts` / `scripts/deploy.sh` gọi `/api/health`). Scheduler FastAPI gọi ngược Next (`localhost:3000/api/...`). `backend/api/*.py` ~2.700 dòng CRUD (coins, narratives, watchlist, dashboard, admin, refresh) ít/không còn consumer. `src/services/api.ts` (client cũ) có 0 consumer.
- **Rủi ro thực tế:** hai nguồn API/schema cho cùng dữ liệu; tài liệu/người mới dễ sửa nhầm phía; bề mặt cần bảo trì và kiểm tra bảo mật. Không có lỗi runtime đã biết; các router đều đang được guard bằng scheduler token.
- **Đề xuất:** task riêng (không thuộc NH-04): xác nhận không còn consumer ngoài → đánh dấu legacy/deprecated trong `backend/main.py` và docs, hoặc xóa ở một đợt dọn dẹp có kiểm soát. Giữ `/api/health` và `/api/compute/coin-analysis`.

### F-10 · Tài liệu P6-FINAL lệch với UI hiện tại — Thấp (tài liệu)

- **Dẫn chứng:** `docs/P6_Upgrade/P6-FINAL_BASELINE_FREEZE_AND_HANDOFF.md` (freeze 2026-08-27) ghi `P3IntelligencePanel/P4DecisionSupportPanel/P5ActionDecisionPanel = 0 active production consumers`, "Legacy Retirement". Nhưng `P5-PROD-07` (2026-09-01) xác nhận 4 panel cùng mount trên Narrative Detail, và `PhaseWorkflow.tsx` (commit `a343fc1`, 2026-09-26) vẫn render P3, P4, P5, P6 panel.
- **Rủi ro thực tế:** người đọc tài liệu freeze P6 có thể kết luận sai rằng P4/P5 không còn trên UI. Không ảnh hưởng code.
- **Đề xuất:** thêm ghi chú "superseded" vào mục Legacy Retirement của P6-FINAL trỏ tới `P5-PROD-07` và `a343fc1` (doc-only, chi phí nhỏ). Không cần đổi code UI.

### F-11 · `src/services/api.ts` không còn consumer — Thấp

- **Dẫn chứng:** grep `apiGet|apiPost|apiPut|apiDelete|from "@/services/api"` trong `src/` (ngoài chính file) = 0.
- **Rủi ro thực tế:** gần như không có; chỉ gây nhầm khi đọc kiến trúc (tưởng frontend gọi FastAPI).
- **Đề xuất:** xóa trong đợt dọn dẹp riêng hoặc khi có task chạm `src/services`.

### F-12 · Vòng runtime nhỏ giữa hai component P3 — Thấp

- **Dẫn chứng:** `src/components/P3HistoricalTrend.tsx` import `classificationChipClass` từ `./P3IntelligencePanel`; `P3IntelligencePanel.tsx` import `P3HistoricalTrend`. Chỉ là helper CSS dùng chung.
- **Rủi ro thực tế:** rất thấp (chỉ 1 chu trình file runtime trong toàn bộ `src/`).
- **Đề xuất:** nếu có sửa 2 component này, chuyển helper sang `src/lib/` hoặc file chung. Không đáng một task riêng.

## 5. Vấn đề chủ yếu mang tính thẩm mỹ / dọn dẹp

| Mục | Bằng chứng | Đánh giá |
| --- | --- | --- |
| File UI quá lớn | `src/app/admin/page.tsx` 3.053 dòng; `src/app/radar/page.tsx` 2.364; `src/app/admin/backtest-section.tsx` 1.402; `src/app/coin/[id]/page.tsx` 1.397; `src/app/track-record/track-record-view.tsx` 1.172 | Không sai chức năng; chi phí đọc/sửa cao. Chỉ tách khi có task chạm trang đó. |
| `src/db/schema.ts` 2.108 dòng | Một file cho toàn bộ schema | Thực tế phổ biến của Drizzle; tách rủi ro migration/import không tương xứng lợi ích. Không làm. |
| Barrel export | `src/lib/p3/index.ts` là entry duy nhất đồng thời re-export service | Liên quan F-04; không phải lỗi riêng. |
| Import P6/P5/P4 type vào component | Type-only | Đúng hướng, giữ nguyên. |
| Tên file "track-record" trùng | Hai domain khác | Không phải trùng lặp chức năng. |

## 6. Thứ tự xử lý đề xuất

Nguyên tắc: rủi ro thấp + giá trị cao trước; không gom refactor lớn.

| Bước | Nội dung | Chi phí | Rủi ro thay đổi | Điều kiện làm |
| --- | --- | --- | --- | --- |
| 1 | **F-01** — xác minh P6 feature engine: đọc DB production (`p6_feature*`, cột version) và xác định pipeline nào đang ghi; ra quyết định wire hoặc retire/doc | S (điều tra) / M (nếu làm) | Trung bình–Cao nếu nối thay legacy | Đề xuất Architect duyệt task điều tra trước |
| 2 | **F-02** — xác nhận chủ ý 3 đường refresh; nếu cần đồng nhất, gom vào `lib/refresh/steps` | S (xác nhận) / M (implementation) | Trung bình (luồng dữ liệu chính) | Sau F-01 để biết pipeline đích |
| 3 | **F-10** — sửa ghi chú P6-FINAL (doc-only); **F-11** dọn `src/services/api.ts` | S | Rất thấp | Có thể làm cùng đợt tài liệu |
| 4 | **F-05** — quy tắc route mỏng; chỉ áp dụng cho route được sửa; ưu tiên `setup-performance`, các route refresh | Liên tục | Thấp nếu làm từng route | Khi có task chạm route tương ứng |
| 5 | **F-04** — tách kernel momentum sang P3 | M–L (đổi import + test P3/P4) | Trung bình (P3 đóng băng) | Chỉ khi có task chạm momentum/P3 |
| 6 | **F-07**, **F-12** — gỡ 2 chu trình nhỏ | S | Rất thấp | Khi có task chạm module/component đó |
| 7 | **F-06**, **F-08** — giảm coupling legacy và tách `lib/market` theo nhóm con | L | Cao nếu làm rộng | Chỉ làm tăng dần trong task nghiệp vụ, không big-bang |
| 8 | **F-09** — quyết định số phận CRUD FastAPI legacy | S (quyết định) / M (dọn) | Thấp–Trung bình | Task riêng, cần Architect duyệt |

## 7. Không đề xuất làm

- Không tách microservices; không dựng thêm service/queue.
- Không tách `lib/market` 35 file hay `schema.ts` thành nhiều file chỉ để "cho đẹp sơ đồ".
- Không đổi ranh giới P3/P4/P5/P6 đang đúng (P4 đọc qua read-service; P5 đọc qua P4; P6 độc lập).
- Không refactor hàng loạt 52 route đang truy cập DB; không thay đổi hành vi refresh/settlement/backtest trong đợt dọn kiến trúc.
- Không đưa `nh-02-review.patch` vào commit.

## 8. Câu hỏi mở cho Architect

1. **F-01:** chấp nhận P6-02 feature engine là "chưa kích hoạt" (ghi tài liệu, giữ code), hay muốn điều tra để nối vào refresh / tách khỏi legacy?
2. **F-02:** refresh theo coin/narrative có chủ ý **không** chạy P6 downstream pipeline không? Nếu không chủ ý, ưu tiên gom orchestration trong task riêng?
3. **F-05:** có chấp nhận quy tắc "route mới/sửa thì đưa logic vào `lib/`" như ràng buộc review, thay vì refactor hàng loạt không?
4. **F-09:** CRUD FastAPI legacy giữ nội bộ (có token), đánh dấu deprecated, hay xóa trong một task riêng?
5. **F-04:** có cần lên kế hoạch tách kernel momentum khỏi `lib/services` trước khi có bất kỳ thay đổi momentum nào không?
