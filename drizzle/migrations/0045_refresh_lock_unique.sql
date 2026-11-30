-- Migration: 0045_refresh_lock_unique.sql
-- AUDIT 2026-11-30 (vòng 3):
--
-- 1) REFRESH-LOCK: chặn hai lượt refresh chạy song song bằng ràng buộc DB thật.
--    Advisory lock trước đó không hiệu lực vì `db` là pool: hai request đồng
--    thời có thể dùng chung một connection và `pg_try_advisory_lock` reentrant
--    theo session → cả hai đều "acquire". Index dưới đây cho phép
--    `INSERT ... ON CONFLICT DO NOTHING` làm bước claim nguyên tử.
--    Bỏ qua `*_trigger` vì wrapper FastAPI tạo dòng đó cho mỗi lượt gọi.
--
-- 2) B-8 drift: `source_status_global_unique` chỉ có trong migration 0043,
--    không khai báo trong schema → `drizzle-kit push` (đường dev) không tạo,
--    khiến upsert `ON CONFLICT (source) WHERE coin_id IS NULL` lỗi 42P10 và
--    refresh trả 500. Tạo lại ở đây để mọi đường setup đều có.
--
-- Idempotent: dedupe dữ liệu cũ trước khi tạo index.

-- 1a) Chỉ giữ dòng STARTED mới nhất (không phải *_trigger), đánh FAILED phần còn lại.
UPDATE scheduler_logs
   SET status = 'FAILED',
       completed_at = COALESCE(completed_at, now()),
       error_message = COALESCE(error_message, 'Trùng lượt STARTED — đóng khi tạo unique index (0045).')
 WHERE status = 'STARTED'
   AND job_name NOT LIKE '%_trigger'
   AND id <> (
     SELECT id FROM scheduler_logs
      WHERE status = 'STARTED' AND job_name NOT LIKE '%_trigger'
      ORDER BY started_at DESC, id DESC
      LIMIT 1
   );

CREATE UNIQUE INDEX IF NOT EXISTS scheduler_logs_single_started
  ON scheduler_logs (status)
  WHERE status = 'STARTED' AND job_name NOT LIKE '%_trigger';

-- 2a) Dedupe dòng global của source_status: giữ dòng mới nhất theo last_attempt.
DELETE FROM source_status a
 USING source_status b
 WHERE a.coin_id IS NULL
   AND b.coin_id IS NULL
   AND a.source = b.source
   AND (a.last_attempt, a.id) < (b.last_attempt, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS source_status_global_unique
  ON source_status (source)
  WHERE coin_id IS NULL;
