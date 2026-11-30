-- Migration: 0042_watchlist_per_user.sql
-- ACC-MGMT (audit 2026-11-30): watchlist trước đây là một danh sách dùng chung,
-- không có chủ sở hữu. Thêm `user_id` để mỗi tài khoản có danh sách riêng;
-- NULL = danh sách công khai của chế độ không bật user-auth.
--
-- Unique cũ trên (coin_id) phải bỏ: nếu giữ, hai user không thể cùng theo dõi
-- một coin. Unique mới (user_id, coin_id) vẫn cho phép nhiều dòng NULL (danh
-- sách chung) — route kiểm tra trùng tường minh cho trường hợp đó.
--
-- Idempotent.

ALTER TABLE watchlists
  ADD COLUMN IF NOT EXISTS user_id integer REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS watchlist_user_idx ON watchlists (user_id);

ALTER TABLE watchlists DROP CONSTRAINT IF EXISTS watchlist_unique;

CREATE UNIQUE INDEX IF NOT EXISTS watchlist_user_coin_unique
  ON watchlists (user_id, coin_id);
