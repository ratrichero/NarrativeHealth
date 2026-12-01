/**
 * DB-ERROR: nhận diện lỗi Postgres đã bị Drizzle bọc.
 *
 * `drizzle-orm` ném `DrizzleQueryError` và đặt lỗi gốc của `pg` vào `cause`.
 * Vì vậy `error.code === "23505"` ở tầng route không bao giờ đúng — route
 * trả 500 thay vì 409 khi trùng khoá. Helper này đi theo chuỗi `cause`.
 */

const MAX_CAUSE_DEPTH = 5;

/** True khi lỗi (hoặc cause của nó) là vi phạm unique constraint (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    if (typeof current !== "object") return false;
    const code = (current as { code?: unknown }).code;
    if (code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }

  return false;
}
