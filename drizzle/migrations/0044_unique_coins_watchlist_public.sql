-- Migration: 0044_unique_coins_watchlist_public.sql
-- Audit bổ sung (2026-11-30): chặn trùng danh sách công khai và trùng symbol coin.

-- 1. Watchlist công khai (user_id IS NULL): partial unique index.
DELETE FROM watchlists a
USING watchlists b
WHERE a.user_id IS NULL
  AND b.user_id IS NULL
  AND a.coin_id = b.coin_id
  AND a.id > b.id;

CREATE UNIQUE INDEX IF NOT EXISTS watchlist_public_coin_unique
  ON watchlists (coin_id)
  WHERE user_id IS NULL;

-- 2. Unique symbol (không phân biệt hoa/thường).
-- Các bảng lịch sử (membership) là bất biến, nên không thể gộp/xoá coin đã được
-- tham chiếu. Đổi tên coin trùng symbol (giữ coin id nhỏ nhất) để thoả unique
-- index mà không mất dữ liệu lịch sử.
UPDATE coins
SET symbol = symbol || '#' || id::text
WHERE id IN (
  SELECT c.id
  FROM coins c
  WHERE EXISTS (
    SELECT 1
    FROM coins k
    WHERE upper(k.symbol) = upper(c.symbol)
      AND k.id < c.id
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS coins_symbol_unique
  ON coins (upper(symbol));
