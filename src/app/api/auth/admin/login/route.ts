/**
 * AUTH-01 — Admin login. Creates the FIRST admin without a token (bootstrap);
 * afterwards requires an existing admin session (setup stays locked).
 */

import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  countActiveAdmins,
  createAdminUser,
  verifyAdminCredentials,
  touchLastLogin,
} from "@/lib/auth/store";
import { signSession, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/session";
import {
  consumeRateLimit,
  LOGIN_IP_LIMIT,
  LOGIN_USER_LIMIT,
  LOGIN_WINDOW_MS,
} from "@/lib/auth/rate-limit";
import { trustedClientIp } from "@/lib/market/rate-limit";
import { logError } from "@/lib/obs/redact";

export const dynamic = "force-dynamic";

/** So sánh token bootstrap timing-safe (độ dài khác → false). */
function tokenEquals(expected: string, got: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(got, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * TOP-REC-DEPLOY FIX — set `secure` only when the login request itself is
 * HTTPS (x-forwarded-proto from a TLS-terminating proxy, or an https URL).
 * On plain HTTP (http://168.138.179.192:3000) the cookie must NOT be marked
 * secure, otherwise the browser drops it and the middleware redirects back
 * to /admin/login forever (login → Set-Cookie dropped → /admin → 302).
 */
function isHttpsRequest(request: NextRequest): boolean {
  const proto =
    request.headers.get("x-forwarded-proto") ??
    request.nextUrl.protocol.replace(":", "");
  return proto === "https";
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      username?: string;
      password?: string;
    } | null;

    const username = body?.username?.trim() ?? "";
    const password = body?.password ?? "";
    if (username.length < 3 || password.length < 8) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Tên đăng nhập tối thiểu 3 ký tự, mật khẩu tối thiểu 8 ký tự.",
        },
        { status: 400 }
      );
    }

    // AUTH-RATE: hai cửa sổ (IP + username) chặn brute-force và DoS bcrypt.
    // Không có IP tin cậy thì bỏ bucket IP dùng chung (xem login/route.ts);
    // giới hạn theo username admin vẫn giữ.
    const ip = trustedClientIp(request.headers);
    const [ipLimit, userLimit] = await Promise.all([
      ip
        ? consumeRateLimit(`login:ip:${ip}`, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS)
        : Promise.resolve(null),
      consumeRateLimit(
        `login:admin:${username.toLowerCase()}`,
        LOGIN_USER_LIMIT,
        LOGIN_WINDOW_MS
      ),
    ]);
    if (!userLimit.allowed || (ipLimit && !ipLimit.allowed)) {
      const retryAfterSec = Math.max(
        userLimit.retryAfterSec,
        ipLimit?.retryAfterSec ?? 0,
        1
      );
      return NextResponse.json(
        { success: false, error: "Quá nhiều lần đăng nhập. Vui lòng thử lại sau ít phút." },
        { status: 429, headers: { "retry-after": String(retryAfterSec) } }
      );
    }

    // Bootstrap chỉ khi KHÔNG còn admin active — tránh trường hợp mọi admin bị
    // tắt nhưng count>0 làm hệ thống khoá vĩnh viễn. Phải kèm
    // ADMIN_BOOTSTRAP_TOKEN (fail-closed khi chưa cấu hình).
    const total = await countActiveAdmins().catch(() => -1);
    if (total < 0) {
      return NextResponse.json(
        { success: false, error: "Không kết nối được cơ sở dữ liệu." },
        { status: 503 }
      );
    }

    if (total === 0) {
      const expected = (process.env.ADMIN_BOOTSTRAP_TOKEN ?? "").trim();
      const provided =
        (body as { bootstrapToken?: unknown } | null)?.bootstrapToken;
      if (!expected) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Chưa cấu hình ADMIN_BOOTSTRAP_TOKEN trên server — không thể tạo admin đầu tiên qua API.",
          },
          { status: 503 }
        );
      }
      if (typeof provided !== "string" || !tokenEquals(expected, provided)) {
        return NextResponse.json(
          { success: false, error: "Bootstrap token không đúng." },
          { status: 401 }
        );
      }

      const admin = await createAdminUser({
        username,
        password,
        displayName: "Administrator",
      });
      const token = await signSession({
        sub: "admin",
        username: admin.username,
        displayName: admin.displayName ?? undefined,
        uid: admin.id,
        ver: admin.sessionVersion,
      });
      const res = NextResponse.json({
        success: true,
        data: { bootstrap: true, username: admin.username },
      });
      // TOP-REC-DEPLOY FIX: cookie must stay valid on plain-HTTP deployments
      // (VPS at http://IP:3000). `secure: true` in production makes the browser
      // silently DROP the Set-Cookie on non-HTTPS origins → login redirect
      // loop. Secure is only safe behind HTTPS.
      res.cookies.set(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_TTL_SECONDS,
        secure: isHttpsRequest(request),
      });
      return res;
    }

    // ── Normal login ──
    const admin = await verifyAdminCredentials(username, password);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: "Sai tên đăng nhập hoặc mật khẩu." },
        { status: 401 }
      );
    }
    await touchLastLogin(admin.id);

    // AUTH_SECRET misconfig must surface clearly (fail-closed with a
    // actionable message instead of a generic 500).
    let token: string;
    try {
      token = await signSession({
        sub: "admin",
        username: admin.username,
        displayName: admin.displayName ?? undefined,
        uid: admin.id,
        ver: admin.sessionVersion,
      });
    } catch (signError) {
      console.error("[POST /api/auth/admin/login] signSession failed:", signError);
      return NextResponse.json(
        {
          success: false,
          error:
            "Máy chủ chưa cấu hình AUTH_SECRET (tối thiểu 32 ký tự) — không thể tạo phiên đăng nhập. Vui lòng bổ sung biến môi trường rồi khởi động lại.",
        },
        { status: 503 }
      );
    }
    const res = NextResponse.json({
      success: true,
      data: { bootstrap: false, username: admin.username },
    });
    res.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
      secure: isHttpsRequest(request),
    });
    return res;
  } catch (error) {
    logError("[POST /api/auth/admin/login] Error:", error);
    return NextResponse.json(
      { success: false, error: "Đăng nhập thất bại. Vui lòng thử lại." },
      { status: 500 }
    );
  }
}
