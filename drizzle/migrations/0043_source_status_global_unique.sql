-- Migration: 0043_source_status_global_unique.sql
-- DATA-QUALITY (audit 2026-11-30): unique (source, coin_id) không bảo vệ dòng
-- global vì `coin_id IS NULL` — Postgres coi mỗi NULL là khác nhau, nên hai
-- lượt refresh đồng thời có thể để lại nhiều dòng "global" và dashboard đọc
-- nhầm dòng đầu. Partial unique index dưới đây chặn đúng trường hợp đó;
-- refresh chuyển sang UPSERT thay vì delete-then-insert.
--
-- Idempotent. Nếu DB đang có dòng trùng, câu lệnh sẽ báo lỗi: xoá dòng cũ hơn
-- rồi chạy lại (giữ dòng mới nhất theo last_attempt).

CREATE UNIQUE INDEX IF NOT EXISTS source_status_global_unique
  ON source_status (source)
  WHERE coin_id IS NULL;
