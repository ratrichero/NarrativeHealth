/**
 * CSRF — so `Origin` của request ghi với host thật của request.
 *
 * Vì sao tách khỏi middleware: middleware chạy sau reverse proxy (nginx,
 * Cloudflare, tunnel). Proxy thường ghi lại `Host` thành địa chỉ nội bộ
 * (`127.0.0.1:3000`) hoặc đổi cổng (80/443 → 3000). Khi đó so sánh
 * `new URL(origin).host !== request.nextUrl.host` sẽ coi **mọi** POST
 * same-origin là cross-site → đăng nhập trả 403 "Cross-site request bị từ
 * chối." (lỗi gặp khi truy cập web qua IP thay vì qua domain).
 *
 * Quy tắc (fail-closed khi không xác định được):
 *   1. Không phải POST/PUT/PATCH/DELETE → không phải mutation.
 *   2. Không có `Origin` → request không đến từ form/fetch của trình duyệt
 *      (curl, scheduler server-to-server) → cho qua như hành vi cũ.
 *   3. `Sec-Fetch-Site: cross-site` → chặn. Header này do trình duyệt đặt và
 *      JavaScript không đổi được, nên nó chặn luôn trường hợp client cố tình
 *      gửi kèm `X-Forwarded-Host` giả để khớp `Origin` giả.
 *   4. Có `Origin`: so **hostname** (bỏ scheme và port) với hostname của
 *      `X-Forwarded-Host`, `Host` hoặc URL middleware dựng, cộng danh sách
 *      `CSRF_TRUSTED_ORIGINS`. So cả port sẽ chặn nhầm khi proxy đổi cổng.
 *   5. Trình duyệt tự khai `Sec-Fetch-Site: same-origin` → cho qua kể cả khi
 *      không so được host (chạy trực tiếp bằng IP, tunnel, proxy ghi lại
 *      `Host`... mà không cần cấu hình gì). Trang web lạ không đặt được giá
 *      trị này, nên đây không phải là nới lỏng CSRF.
 */

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const TRUSTED_ORIGINS_VAR = "CSRF_TRUSTED_ORIGINS";

/**
 * Hostname chuẩn hoá từ `Origin`, `Host` hoặc `X-Forwarded-Host`:
 * bỏ scheme/path/credentials, lấy entry đầu tiên của danh sách phân tách bằng
 * dấu phẩy, lowercase, bỏ dấu chấm cuối, bỏ port (IPv6 `[::1]` được giữ).
 * `null` cho `Origin: null` (iframe sandbox) và giá trị không parse được.
 */
export function hostnameOf(value: string | null | undefined): string | null {
  if (value == null) return null;
  const first = String(value).split(",")[0].trim();
  if (!first || first.toLowerCase() === "null") return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(first)
    ? first
    : `http://${first}`;
  try {
    const host = new URL(withScheme).hostname.toLowerCase().replace(/\.$/, "");
    return host || null;
  } catch {
    return null;
  }
}

/** `CSRF_TRUSTED_ORIGINS` (origin hoặc hostname, phân tách bằng phẩy/khoảng trắng). */
export function parseTrustedOrigins(
  raw: string | null | undefined
): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of String(raw).split(/[,\s]+/)) {
    const host = hostnameOf(part);
    if (host) seen.add(host);
  }
  return Array.from(seen);
}

export interface CrossSiteInput {
  method: string;
  origin?: string | null;
  /** `Sec-Fetch-Site` của trình duyệt, khi có. */
  secFetchSite?: string | null;
  /** Hostname thật theo thứ tự tin cậy: x-forwarded-host, host, nextUrl.host. */
  hosts?: Array<string | null | undefined>;
  /** Hostname được khai báo thêm qua env (vd. proxy ẩn hoàn toàn host). */
  trustedHosts?: string[];
}

/** `true` = request ghi này bị coi là cross-site và phải chặn (403). */
export function isCrossSiteMutation(input: CrossSiteInput): boolean {
  if (!MUTATING_METHODS.has((input.method ?? "").toUpperCase())) return false;

  const origin = input.origin?.trim();
  if (!origin) return false;

  const secFetchSite = (input.secFetchSite ?? "").trim().toLowerCase();
  if (secFetchSite === "cross-site") return true;
  // Trình duyệt xác nhận request phát ra từ chính origin đang mở — không phụ
  // thuộc proxy/host mà middleware nhìn thấy.
  if (secFetchSite === "same-origin") return false;

  const originHost = hostnameOf(origin);
  if (!originHost) return true;

  const candidates = new Set<string>();
  for (const host of input.hosts ?? []) {
    const normalized = hostnameOf(host);
    if (normalized) candidates.add(normalized);
  }
  for (const host of input.trustedHosts ?? []) {
    const normalized = hostnameOf(host);
    if (normalized) candidates.add(normalized);
  }

  return !candidates.has(originHost);
}
