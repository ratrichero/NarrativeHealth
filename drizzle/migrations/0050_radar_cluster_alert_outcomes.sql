-- Migration: 0050_radar_cluster_alert_outcomes.sql
-- RADAR-CLUSTER-OUTCOME: đo outcome thật cho alert cụm (Telegram/webhook).
--
-- 1) radar_cluster_alert_log — mỗi sự kiện cụm đã đưa vào outbox một dòng,
--    giữ hướng cụm, member, giá vào lệnh lúc alert (nếu có) và kênh đã gửi.
-- 2) radar_cluster_alert_outcome — outcome theo horizon 1h/4h/24h/3d/7d cho
--    cụm: return trung bình (equal-weight) của các member, relative với BTC,
--    và win theo hướng cụm (up: return > 0, down: return < 0).
--
-- Idempotent: CREATE ... IF NOT EXISTS. Không tạo bảng đo thứ hai cho alert row.

CREATE TABLE IF NOT EXISTS radar_cluster_alert_log (
  id               bigserial PRIMARY KEY,
  event_key        varchar(240) NOT NULL,
  logged_at        timestamptz  NOT NULL,
  side             varchar(16)  NOT NULL,
  cluster_id       varchar(160) NOT NULL,
  label            varchar(200) NOT NULL,
  event_type       varchar(32)  NOT NULL,
  tier             varchar(12),
  direction        varchar(8)   NOT NULL,
  avg_change_pct   real         NOT NULL,
  leader           varchar(32),
  members          jsonb        NOT NULL,
  entry_prices     jsonb        NOT NULL DEFAULT '{}'::jsonb,
  btc_price        real,
  channels         jsonb        NOT NULL DEFAULT '[]'::jsonb,
  created_at       timestamptz  NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS radar_cluster_alert_log_event_unique
  ON radar_cluster_alert_log (event_key);

CREATE INDEX IF NOT EXISTS radar_cluster_alert_log_logged_idx
  ON radar_cluster_alert_log (logged_at);

CREATE TABLE IF NOT EXISTS radar_cluster_alert_outcome (
  id               bigserial PRIMARY KEY,
  log_id           bigint       NOT NULL REFERENCES radar_cluster_alert_log(id) ON DELETE CASCADE,
  horizon          varchar(4)   NOT NULL,
  computed_at      timestamptz  NOT NULL DEFAULT now(),
  avg_return_pct   real,
  avg_relative_pct real,
  measured_members integer      NOT NULL DEFAULT 0,
  member_count     integer      NOT NULL DEFAULT 0,
  -- Số member phải dùng giá đóng cửa gần nhất thay vì giá snapshot lúc alert.
  fallback_members integer      NOT NULL DEFAULT 0,
  win              boolean
);

-- An toàn khi file từng chạy bản cũ (CREATE TABLE IF NOT EXISTS không thêm cột).
ALTER TABLE radar_cluster_alert_outcome
  ADD COLUMN IF NOT EXISTS fallback_members integer NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS radar_cluster_alert_outcome_log_horizon_unique
  ON radar_cluster_alert_outcome (log_id, horizon);

CREATE INDEX IF NOT EXISTS radar_cluster_alert_outcome_horizon_idx
  ON radar_cluster_alert_outcome (horizon);

-- Tăng tốc truy vấn precision cụm: lọc nhanh digest SENT theo payload và
-- theo cửa sổ created_at (thay vì quét toàn bảng outbox).
CREATE INDEX IF NOT EXISTS radar_alert_outbox_cluster_events_gin_idx
  ON radar_alert_outbox USING GIN ((payload->'clusterEventKeys') jsonb_path_ops);

CREATE INDEX IF NOT EXISTS radar_alert_outbox_cluster_digest_sent_idx
  ON radar_alert_outbox (created_at)
  WHERE channel = 'telegram' AND status = 'SENT' AND alert_key LIKE 'cluster-digest|%';
