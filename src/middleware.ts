import { NextRequest, NextResponse } from "next/server";
import { verifySession, SESSION_COOKIE } from "@/lib/auth/session";
import { isCrossSiteMutation, parseTrustedOrigins } from "@/lib/http/same-origin";
import { logEvent } from "@/lib/obs/event-log";
import { requestIdFromHeaders } from "@/lib/obs/request-id";
import { isSchedulerTokenRoute } from "@/lib/env/scheduler-routes";

/**
 * AUTH-01 — Access control (Edge middleware):
 *
 *   1. ADMIN — ALWAYS ON, fail-closed: /admin, /admin/* and /api/admin/*
 *      require an admin session JWT (httpOnly cookie, HS256 via `jose`).
 *      Pages → 302 /admin/login?returnTo=… ; APIs → 401 JSON. Any DB/secret
 *      problem denies access instead of opening it.
 *
 *   2. USER — optional global toggle in `app_settings` (key "auth_enabled").
 *      Edge has no DB driver, so the gate probes the internal Node endpoint
 *      /api/auth/mode (same pattern as the SEO resolver below). When ON and
 *      the visitor has no session: pages → 302 /login?returnTo=…, APIs →
 *      401 JSON. The probe is fail-open on transport error (transient
 *      startup/DB hiccups must not brick the whole site); the sensitive
 *      admin layer above stays strictly fail-closed.
 *
 * SEO-friendly URLs — additive only (không đổi gốc).
 *
 * URL đẹp dạng id-slug là canonical:
 *
 *   /coin/36-arb    → phục vụ trực tiếp (parseInt("36-arb") === 36, page/API
 *                     nguyên trạng — "hiểu sẵn" dạng id-slug)
 *   /coin/36        → 308 lên /coin/36-arb (canonical hóa, chống duplicate
 *                     content giữa id và id-slug)
 *   /coin/arb       → resolve symbol/name thật qua API nội bộ → 308 /coin/36-arb
 *
 * Tương tự cho /narrative. Mọi redirect đều qua resolve thành công — nếu API
 * nội bộ lỗi/timeout thì URL cũ đi tiếp như hành vi gốc (không bao giờ vỡ
 * link cũ). URL xấu cũ được 308 vĩnh viễn, search engine tự chuyển index.
 */

const RESERVED = new Set([
  "admin",
  "api",
  "refresh",
  "watchlist",
  "snapshots",
  "square-analytics",
]);

/**
 * Node runtime ở sau proxy nội bộ. `PORT` có thể khác 3000 khi pm2 đặt biến
 * này, nên cho phép override tường minh; nếu probe sai cổng thì lớp user-auth
 * sẽ fail-open — đó là lý do có `INTERNAL_API_ORIGIN`.
 */
const INTERNAL_ORIGIN =
  process.env.INTERNAL_API_ORIGIN?.replace(/\/+$/, "") ||
  `http://127.0.0.1:${process.env.PORT ?? 3000}`;

/** Proxy ẩn hoàn toàn host công khai → khai báo thêm qua env (không bắt buộc). */
const TRUSTED_CSRF_ORIGINS = parseTrustedOrigins(process.env.CSRF_TRUSTED_ORIGINS);

const SESSION_CHECK_PATH = "/api/auth/check";

// MW-CACHE: short in-isolate TTL caches so crawler hits on SEO URLs and
// session-bearing page loads do not trigger an internal HTTP round trip every
// time. IDs/slugs are immutable; session/mode caches stay very short.
const RESOLVE_TTL_MS = 10 * 60 * 1000;
const MODE_TTL_MS = 15 * 1000;
const SESSION_TTL_MS = 10 * 1000;
const CACHE_MAX = 2000;

function cacheSet<V>(map: Map<string, { value: V; expires: number }>, key: string, value: V, ttlMs: number) {
  if (map.size >= CACHE_MAX) {
    const now = Date.now();
    for (const [k, entry] of map) if (entry.expires <= now) map.delete(k);
    if (map.size >= CACHE_MAX) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, { value, expires: Date.now() + ttlMs });
}

function cacheGet<V>(map: Map<string, { value: V; expires: number }>, key: string): V | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

type Resolved = { id: number; slug: string } | null;
const resolveCache = new Map<string, { value: Resolved; expires: number }>();
const modeCache = new Map<string, { value: boolean; expires: number }>();
const sessionCache = new Map<string, { value: "valid" | "invalid" | "unknown"; expires: number }>();

async function resolve(
  kind: "coin" | "narrative",
  key: string
): Promise<Resolved> {
  const cacheKey = `${kind}:${key}`;
  const hit = cacheGet(resolveCache, cacheKey);
  if (hit !== undefined) return hit;
  try {
    // Edge runtime không mang driver DB — resolve qua API nội bộ.
    const res = await fetch(
      `${INTERNAL_ORIGIN}/api/seo/${kind}/${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(1500), cache: "no-store" }
    );
    const body = (await res.json()) as {
      success?: boolean;
      data?: { id?: number; slug?: string };
    };
    if (typeof body?.data?.id !== "number" || typeof body?.data?.slug !== "string") {
      // Not found: cache briefly as null to avoid hammering the resolver.
      cacheSet(resolveCache, cacheKey, null, 30_000);
      return null;
    }
    const found = { id: body.data.id, slug: body.data.slug };
    cacheSet(resolveCache, cacheKey, found, RESOLVE_TTL_MS);
    return found;
  } catch {
    // Resolve fail (app khởi động, timeout...) → để request đi tiếp như cũ.
    return null;
  }
}

/** Probe the user-auth toggle through the Node runtime (no DB in Edge). */
async function userAuthEnabled(): Promise<boolean> {
  const hit = cacheGet(modeCache, "mode");
  if (hit !== undefined) return hit;
  try {
    const res = await fetch(`${INTERNAL_ORIGIN}/api/auth/mode`, {
      signal: AbortSignal.timeout(1500),
      cache: "no-store",
    });
    const body = (await res.json()) as { success?: boolean; data?: { authEnabled?: boolean } };
    const enabled = body?.data?.authEnabled === true;
    cacheSet(modeCache, "mode", enabled, MODE_TTL_MS);
    return enabled;
  } catch {
    // Probe fail → không chặn người dùng (fail-open cho lớp tùy chọn này).
    return false;
  }
}

/**
 * AUTH-REVOKE — hỏi Node runtime xem phiên còn sống không (session_version +
 * is_active). "unknown" khi transport lỗi để caller tự chọn fail-open/closed.
 */
async function sessionState(token: string): Promise<"valid" | "invalid" | "unknown"> {
  const hit = cacheGet(sessionCache, token);
  if (hit !== undefined) return hit;
  try {
    const res = await fetch(`${INTERNAL_ORIGIN}${SESSION_CHECK_PATH}`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      signal: AbortSignal.timeout(1500),
      cache: "no-store",
    });
    const state = res.ok ? "valid" : "invalid";
    cacheSet(sessionCache, token, state, SESSION_TTL_MS);
    return state;
  } catch {
    return "unknown";
  }
}

function canonicalRedirect(
  request: NextRequest,
  basePath: "coin" | "narrative",
  id: number,
  slug: string
): NextResponse {
  return NextResponse.redirect(
    new URL(`/${basePath}/${id}-${slug}`, request.url),
    308
  );
}

async function handleRequest(request: NextRequest, requestId: string) {
  const { pathname } = request.nextUrl;
  const pass = () => {
    const headers = new Headers(request.headers);
    headers.set("x-request-id", requestId);
    return NextResponse.next({ request: { headers } });
  };

  // ─── CSRF: chặn mọi request ghi cross-site ───
  // So theo hostname + X-Forwarded-Host, và tin `Sec-Fetch-Site: same-origin`
  // của trình duyệt (xem src/lib/http/same-origin.ts): sau proxy `Host` có thể
  // đã bị ghi lại thành địa chỉ nội bộ, so sánh cứng với nó làm login
  // same-origin bị 403 — kể cả khi chạy trực tiếp bằng IP, không có nginx.
  if (
    isCrossSiteMutation({
      method: request.method,
      origin: request.headers.get("origin"),
      secFetchSite: request.headers.get("sec-fetch-site"),
      hosts: [
        request.headers.get("x-forwarded-host"),
        request.headers.get("host"),
        request.nextUrl.host,
      ],
      trustedHosts: TRUSTED_CSRF_ORIGINS,
    })
  ) {
    logEvent("warn", "csrf.blocked", {
      method: request.method,
      path: pathname,
      origin: request.headers.get("origin"),
      host: request.headers.get("host"),
      forwardedHost: request.headers.get("x-forwarded-host"),
      secFetchSite: request.headers.get("sec-fetch-site"),
      requestId,
    });
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { success: false, error: "Cross-site request bị từ chối." },
        { status: 403 }
      );
    }
    return new NextResponse("Cross-site request bị từ chối.", { status: 403 });
  }

  // ─── AUTH-01 · Lớp 1: ADMIN — luôn bật, fail-closed ───
  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isAdminApi =
    pathname === "/api/admin" || pathname.startsWith("/api/admin/");
  const isAdminLogin = pathname === "/admin/login";

  // REQUEST-ID: dấu vết ở edge cho mọi mutation admin/catalog được middleware
  // cho qua — kể cả route không ghi audit row. Cùng requestId với log route
  // (admin.audit) và admin_audit_log.request_id.
  const isMutation = request.method !== "GET" && request.method !== "HEAD";
  const isCatalogMutation =
    isMutation && /^\/api\/(coins|narratives)(\/|$)/.test(pathname);
  const logAdminMutation = () => {
    if (!isMutation || (!isAdminApi && !isCatalogMutation)) return;
    logEvent("info", "admin.mutation.received", {
      requestId,
      method: request.method,
      path: pathname,
      scope: isAdminApi ? "admin" : "catalog",
    });
  };

  if (isAdminPage || isAdminApi) {
    if (isAdminLogin) return pass(); // trang đăng nhập
    if (pathname === "/api/auth/admin/login") return pass();

    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const session = await verifySession(token).catch(() => null);
    // AUTH-REVOKE: JWT hợp lệ chưa đủ — phải khớp DB. Admin layer fail-closed:
    // mọi lỗi/không xác định đều coi như không có phiên.
    const adminOk =
      session?.sub === "admin" && token ? (await sessionState(token)) === "valid" : false;

    if (isAdminPage) {
      if (adminOk) return pass();
      const login = new URL("/admin/login", request.url);
      login.searchParams.set("returnTo", pathname + (request.nextUrl.search || ""));
      return NextResponse.redirect(login);
    }

    if (adminOk) {
      logAdminMutation();
      return pass();
    }
    return NextResponse.json(
      { success: false, error: "Unauthorized — admin session required." },
      { status: 401 }
    );
  }

  // ─── AUTH-01 · Lớp 2: USER — toggle toàn cục (mặc định TẮT) ───
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  let session = await verifySession(token).catch(() => null);

  // AUTH-REVOKE: tài khoản bị tắt / đổi mật khẩu thì phiên cũ mất hiệu lực
  // ngay. Transport lỗi ("unknown") giữ nguyên JWT để không brick site.
  if (session && token && pathname !== SESSION_CHECK_PATH) {
    const state = await sessionState(token);
    if (state === "invalid") session = null;
  }
  const isAuthApi = pathname.startsWith("/api/auth/");
  // Trang auth công khai: đăng nhập + đăng ký (đăng ký không cần xác thực —
  // ACC-MGMT: register xong là dùng được ngay, không qua email verification).
  const isPublicAuthPage =
    pathname === "/login" || pathname === "/register";
  // Telegram webhook tự xác thực bằng secret token riêng (RADAR-TG P4), nên
  // không được chặn bởi lớp user-auth toàn cục.
  const isTelegramWebhook = pathname === "/api/telegram/webhook";
  // SCHEDULER-AUTH: route Node tự kiểm X-Scheduler-Token (env đọc lúc chạy),
  // nên lớp user-auth toàn cục không chặn các đường trong danh sách dùng chung.
  const isSchedulerRoute = isSchedulerTokenRoute(pathname);
  const isStatic =
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname.startsWith("/images") ||
    pathname.startsWith("/icons");

  if (
    !session &&
    !isPublicAuthPage &&
    !isAdminLogin &&
    !isAuthApi &&
    !isTelegramWebhook &&
    !isSchedulerRoute &&
    !isStatic
  ) {
    if (await userAuthEnabled()) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json(
          { success: false, error: "Unauthorized — login required." },
          { status: 401 }
        );
      }
      const login = new URL("/login", request.url);
      login.searchParams.set("returnTo", pathname + (request.nextUrl.search || ""));
      return NextResponse.redirect(login);
    }
  }

  // ─── SEO canonical redirects (hành vi cũ, giữ nguyên) ───
  const coinMatch = pathname.match(/^\/coin\/([^/]+)$/);
  if (coinMatch) {
    const raw = coinMatch[1].toLowerCase();

    // id thuần → 308 lên URL canonical id-slug
    if (/^\d+$/.test(raw)) {
      const found = await resolve("coin", raw);
      return found
        ? canonicalRedirect(request, "coin", found.id, found.slug)
        : pass();
    }

    // "<id>-<slug>" → phục vụ trực tiếp (canonical)
    if (/^\d+-/.test(raw)) return pass();

    // slug thuần → resolve khi khớp symbol/name thật
    if (!RESERVED.has(raw)) {
      const found = await resolve("coin", raw);
      if (found) return canonicalRedirect(request, "coin", found.id, found.slug);
    }
    return pass();
  }

  const narrativeMatch = pathname.match(/^\/narrative\/([^/]+)$/);
  if (narrativeMatch) {
    const raw = narrativeMatch[1].toLowerCase();

    if (/^\d+$/.test(raw)) {
      const found = await resolve("narrative", raw);
      return found
        ? canonicalRedirect(request, "narrative", found.id, found.slug)
        : pass();
    }

    if (/^\d+-/.test(raw)) return pass();

    if (!RESERVED.has(raw)) {
      const found = await resolve("narrative", raw);
      if (found) {
        return canonicalRedirect(request, "narrative", found.id, found.slug);
      }
    }
    return pass();
  }

  // Catalog mutation (coin/narrative) không bị middleware chặn — quyền do
  // route tự kiểm tra — nên log ở đây để vẫn có dấu vết cùng requestId.
  logAdminMutation();
  return pass();
}

/**
 * REQUEST-ID: một id cho mỗi request — giữ id do proxy/client gửi (đã chuẩn
 * hoá), nếu không có thì sinh mới. Gắn id lên MỌI response đi qua middleware:
 * redirect, 401/403, và cả các nhánh `NextResponse.next()` không dùng `pass()`.
 * Cùng id này đi vào log edge, log route và audit row.
 */
export async function middleware(request: NextRequest) {
  const requestId = requestIdFromHeaders(request.headers);
  const response = await handleRequest(request, requestId);
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  // Chạy trên mọi route trừ tài nguyên tĩnh Next — để lớp user-auth phủ được
  // toàn bộ trang. Các nhánh SEO/admin chỉ kích hoạt trên đúng đường của chúng.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
