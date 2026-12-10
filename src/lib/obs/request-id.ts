/**
 * REQUEST-ID — một id cho mỗi request, dùng chung giữa middleware, route handler,
 * audit log và structured log.
 *
 * Middleware sinh `x-request-id` khi client/proxy chưa gửi, nên mọi nơi đọc lại
 * header này sẽ thấy cùng một giá trị: log JSON ở edge → `admin_audit_log` →
 * dòng log ở route. Giá trị lạ (quá dài, ký tự điều khiển, newline) bị bỏ và
 * thay bằng UUID mới để không chèn được nội dung giả vào log.
 *
 * Edge-safe: không import `next`, `pg` hay `server-only`.
 */

export const REQUEST_ID_HEADER = "x-request-id";

/** Postgres column là varchar(128); giữ đúng giới hạn đó ở đây. */
export const REQUEST_ID_MAX_LENGTH = 128;

/** Chỉ chấp nhận ký tự an toàn cho log một dòng (không space, newline, dấu nháy). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]+$/;

/** Chuẩn hoá id do client gửi; `null` khi rỗng, quá dài hoặc có ký tự không an toàn. */
export function normalizeRequestId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > REQUEST_ID_MAX_LENGTH) return null;
  return SAFE_REQUEST_ID.test(value) ? value : null;
}

/** Id từ header của request; sinh UUID mới khi thiếu hoặc không hợp lệ. */
export function requestIdFromHeaders(headers: {
  get(name: string): string | null;
}): string {
  return normalizeRequestId(headers.get(REQUEST_ID_HEADER)) ?? crypto.randomUUID();
}
