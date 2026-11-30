/**
 * AUTH-RATE — fixed-window rate limit lưu trong Postgres.
 *
 * Vì sao không dùng Map trong RAM: restart pm2 reset sạch bộ đếm, và mỗi
 * instance có cửa sổ riêng nên kẻ tấn công chỉ cần gửi song song là vượt hạn
 * mức. Bảng `rate_limits` giữ trạng thái qua restart và dùng chung mọi worker.
 *
 * Mỗi `key` là một cửa sổ riêng (`login:ip:1.2.3.4`, `register:ip:...`).
 * Ghi bằng một câu UPSERT nguyên tử nên hai request đồng thời không đếm thiếu.
 */

import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface RateLimitOutcome {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  limit: number;
}

interface CounterRow {
  count: number;
  window_start: Date;
}

/**
 * Tiêu một lượt cho `key`. Cửa sổ cố định: hết `windowMs` thì đếm lại từ 1.
 * Lỗi DB → cho qua (caller nào cần chặt đã phải đọc DB để xác thực trước đó).
 */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitOutcome> {
  const safeLimit = Math.max(1, Math.floor(limit));
  if (safeLimit === 0) {
    return { allowed: true, remaining: 0, retryAfterSec: 0, limit: 0 };
  }

  try {
    const result = await db.execute(sql`
      INSERT INTO rate_limits (key, window_start, count)
      VALUES (${key}, now(), 1)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE
          WHEN rate_limits.window_start < now() - (${windowMs}::int * interval '1 millisecond')
          THEN 1 ELSE rate_limits.count + 1 END,
        window_start = CASE
          WHEN rate_limits.window_start < now() - (${windowMs}::int * interval '1 millisecond')
          THEN now() ELSE rate_limits.window_start END
      RETURNING count, window_start
    `);

    const rows = (result as unknown as { rows?: CounterRow[] }).rows ?? [];
    const row = rows[0];
    if (!row) return { allowed: true, remaining: safeLimit, retryAfterSec: 0, limit: safeLimit };

    // Dọn bộ đếm cũ (>1 ngày) theo xác suất để bảng không phình vô hạn.
    if (Math.random() < 0.01) {
      cleanupExpiredRateLimits().catch(() => {});
    }

    const count = Number(row.count);
    const startedAt = new Date(row.window_start).getTime();
    const retryAfterSec = Math.max(
      0,
      Math.ceil((startedAt + windowMs - Date.now()) / 1000)
    );

    return {
      allowed: count <= safeLimit,
      remaining: Math.max(0, safeLimit - count),
      retryAfterSec: count <= safeLimit ? 0 : retryAfterSec,
      limit: safeLimit,
    };
  } catch (error) {
    console.warn("[AUTH-RATE] counter unavailable:", error instanceof Error ? error.message : error);
    return { allowed: true, remaining: safeLimit, retryAfterSec: 0, limit: safeLimit };
  }
}

/** Hai cửa sổ cho login: theo IP (rộng) và theo username (hẹp). */
export async function cleanupExpiredRateLimits(): Promise<void> {
  try {
    await db.execute(sql`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`);
  } catch (error) {
    console.warn("[AUTH-RATE] cleanup failed:", error instanceof Error ? error.message : error);
  }
}

export const LOGIN_IP_LIMIT = 20;
export const LOGIN_USER_LIMIT = 8;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const REGISTER_IP_LIMIT = 5;
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;
