/**
 * Log sự kiện vận hành dạng một dòng JSON — grep/jq được trên `pm2 logs`,
 * không phụ thuộc dịch vụ ngoài. Edge-safe: chỉ dùng console.
 */
type Level = "info" | "warn" | "error";

export function logEvent(level: Level, event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
