// RADAR-RATE: sliding-window rate limit trong RAM cho các route public.

import { peekRadarRuntimeConfig } from "@/lib/settings/radar-config";
// Mỗi instance có cửa sổ riêng; đủ để chặn lạm dụng đơn giản, không thay WAF.

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  limit: number;
  windowMs: number;
}

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const previous = this.hits.get(key) ?? [];
    const recent = previous.filter((t) => t > cutoff);

    if (recent.length >= this.max) {
      const retryMs = Math.max(0, recent[0] + this.windowMs - now);
      this.hits.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)),
        limit: this.max,
        windowMs: this.windowMs,
      };
    }

    recent.push(now);
    this.hits.set(key, recent);
    return {
      allowed: true,
      remaining: Math.max(0, this.max - recent.length),
      retryAfterSec: 0,
      limit: this.max,
      windowMs: this.windowMs,
    };
  }

  reset(): void {
    this.hits.clear();
  }
}

function envInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : fallback;
}

export function listLimitPerMinute(): number {
  return envInt("RADAR_LIST_PER_IP_PER_MIN", 30);
}

export function briefLimitPerHour(): number {
  return envInt("RADAR_BRIEF_PER_IP_PER_HOUR", 10);
}

export function briefDailyLimit(): number {
  return envInt("RADAR_BRIEF_DAILY_LIMIT", 200);
}

export function trackRecordLimitPerMinute(): number {
  return envInt("RADAR_TRACK_RECORD_PER_IP_PER_MIN", 15);
}

// RATE-LIMIT-CONFIG: không có IP tin cậy thì mọi rate limit bảo mật (login,
// chat) hoặc bị bypass (khoá do client tự chọn) hoặc dùng chung bucket
// "unknown" (một client khoá cả site). Cảnh báo to, một lần, khi chạy production.
if (process.env.NODE_ENV === "production" && process.env.TRUST_PROXY !== "1") {
  console.warn(
    "[RATE-LIMIT] TRUST_PROXY chưa bật: không xác định được IP client. " +
      "Rate limit theo IP sẽ bị bỏ qua (login/register) hoặc dùng bucket chung (các route market). " +
      "Nếu chạy sau reverse proxy/Cloudflare, đặt TRUST_PROXY=1 và để proxy ghi đè x-real-ip/cf-connecting-ip."
  );
}

/** Payload một ngày là full JSON của track record — trần riêng, chặt hơn list. */
export function snapshotPayloadLimitPerMinute(): number {
  return envInt("RADAR_SNAPSHOT_PAYLOAD_PER_IP_PER_MIN", 30);
}

/**
 * IP cho rate limit. Không tin X-Forwarded-For mặc định vì client tự gửi được.
 * Chỉ dùng header do edge/proxy ghi đè (Cloudflare, reverse proxy).
 * `RADAR_TRUST_XFF=1` mới đọc XFF, và lấy hop phải nhất (sát proxy nhất)
 * thay vì phần tử đầu do client có thể chèn.
 */
/**
 * IP chỉ khi có nguồn đáng tin (proxy đã bật TRUST_PROXY/RADAR_TRUST_XFF).
 * Trả `null` khi không xác định được — nơi gọi phải quyết định: KHÔNG dùng
 * bucket chung "unknown" cho giới hạn bảo mật, vì một client xấu sẽ khoá
 * toàn bộ người dùng khác (self-DoS).
 */
export function trustedClientIp(headers: Headers): string | null {
  const ip = clientIpFromHeaders(headers);
  return ip === "unknown" ? null : ip;
}

export function clientIpFromHeaders(headers: Headers): string {
  // Chỉ tin IP do proxy ghi khi đã bật trust proxy rõ ràng. Mặc định (không có
  // TRUST_PROXY=1) coi mọi header IP là client tự gửi được — tránh bypass rate
  // limit bằng cách đổi `x-real-ip`/`cf-connecting-ip`.
  if (process.env.TRUST_PROXY === "1") {
    const cf = headers.get("cf-connecting-ip")?.trim();
    if (cf) return cf.slice(0, 64);

    const real = headers.get("x-real-ip")?.trim();
    if (real) return real.slice(0, 64);
  }

  if (process.env.RADAR_TRUST_XFF === "1") {
    const parts = (headers.get("x-forwarded-for") ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last.slice(0, 64);
  }

  return "unknown";
}

/**
 * RATE-KEY: khi không xác định được IP (thiếu cf-connecting-ip/x-real-ip) thì
 * KHÔNG dùng chung một bucket "unknown" — một client xấu sẽ đốt hết hạn mức
 * của cả site. Dùng khoá phụ (vd. symbol) để tách bucket, và coi đây là
 * phương án giảm thiểu: cấu hình proxy ghi IP mới là bản sửa gốc.
 */
export function rateLimitKey(headers: Headers, fallback?: string): string {
  const ip = clientIpFromHeaders(headers);
  if (ip !== "unknown") return ip;
  const extra = (fallback ?? "").trim().toLowerCase().slice(0, 48);
  return extra ? `anon:${extra}` : "unknown";
}

/**
 * Rate limit cho track-record công khai. Khi chưa có IP tin cậy (TRUST_PROXY
 * chưa bật) thì KHÔNG dùng chung bucket "unknown": một client sẽ chặn cả site.
 * Bỏ lượt kiểm theo IP (payload đã có cache 60 giây nên tải DB thấp); bật
 * TRUST_PROXY=1 sau proxy để giới hạn theo IP hoạt động lại.
 */
export function checkTrackRecordRate(headers: Headers): RateLimitResult | null {
  const ip = trustedClientIp(headers);
  if (!ip) return null;
  return trackRecordLimiter.check(ip);
}

// Singleton cho từng route — module cache sống theo process.
export const listLimiter = new SlidingWindowLimiter(listLimitPerMinute(), 60_000);
export const briefIpLimiter = new SlidingWindowLimiter(briefLimitPerHour(), 3_600_000);
export const trackRecordLimiter = new SlidingWindowLimiter(trackRecordLimitPerMinute(), 60_000);
export const snapshotPayloadLimiter = new SlidingWindowLimiter(
  snapshotPayloadLimitPerMinute(),
  60_000
);

let catalystLimit = peekRadarRuntimeConfig().catalystPerIpPerMin;
let catalystLimiterInstance = new SlidingWindowLimiter(catalystLimit, 60_000);

/**
 * RADAR-06: endpoint catalyst gọi LLM/DB nên có trần riêng theo IP.
 * Trần đọc từ config runtime nên đổi trên Admin có hiệu lực ngay (không restart).
 */
export function getCatalystLimiter(): SlidingWindowLimiter {
  const limit = peekRadarRuntimeConfig().catalystPerIpPerMin;
  if (limit !== catalystLimit) {
    catalystLimit = limit;
    catalystLimiterInstance = new SlidingWindowLimiter(limit, 60_000);
  }
  return catalystLimiterInstance;
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
  };
  if (!result.allowed) headers["Retry-After"] = String(result.retryAfterSec);
  return headers;
}
