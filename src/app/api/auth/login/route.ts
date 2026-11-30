/**
 * ACC-MGMT — End-user login. Same credentials namespace rules as admin login
 * (one form decides layer by what the username matches): a USER account gets
 * a user session; admin accounts must use /admin/login.
 */

import { NextRequest, NextResponse } from "next/server";
import { verifyUserCredentials, touchUserLastLogin } from "@/lib/auth/store";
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
    if (!username || !password) {
      return NextResponse.json(
        { success: false, error: "Vui lòng nhập tên đăng nhập và mật khẩu." },
        { status: 400 }
      );
    }

    // AUTH-RATE: giới hạn theo IP và theo username trước khi chạm bcrypt —
    // chặn brute-force đồng thời chặn DoS CPU (mỗi lượt bcrypt ~60ms).
    // Không có IP tin cậy (chưa bật TRUST_PROXY) thì BỎ bucket IP: bucket chung
    // `unknown` biến 20 lần thử sai của bất kỳ ai thành lệnh khoá đăng nhập của
    // toàn site trong 15 phút. Giới hạn theo username vẫn giữ nguyên.
    const ip = trustedClientIp(request.headers);
    const [ipLimit, userLimit] = await Promise.all([
      ip
        ? consumeRateLimit(`login:ip:${ip}`, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS)
        : Promise.resolve(null),
      consumeRateLimit(
        `login:user:${username.toLowerCase()}`,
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

    const user = await verifyUserCredentials(username, password);
    if (!user) {
      return NextResponse.json(
        { success: false, error: "Sai tên đăng nhập hoặc mật khẩu." },
        { status: 401 }
      );
    }
    await touchUserLastLogin(user.id);

    let token: string;
    try {
      token = await signSession({
        sub: "user",
        username: user.username,
        displayName: user.displayName ?? undefined,
        uid: user.id,
        ver: user.sessionVersion,
      });
    } catch (signError) {
      console.error("[POST /api/auth/login] signSession failed:", signError);
      return NextResponse.json(
        {
          success: false,
          error:
            "Máy chủ chưa cấu hình AUTH_SECRET (tối thiểu 32 ký tự) — không thể tạo phiên đăng nhập.",
        },
        { status: 503 }
      );
    }

    const res = NextResponse.json({
      success: true,
      data: { username: user.username },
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
    logError("[POST /api/auth/login]", error);
    return NextResponse.json(
      { success: false, error: "Đăng nhập thất bại." },
      { status: 500 }
    );
  }
}
