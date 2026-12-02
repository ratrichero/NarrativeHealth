/**
 * AUTH-GUARD — Node-runtime authorization helpers for routes that live OUTSIDE
 * `/api/admin/*` (middleware only covers that namespace).
 *
 * Three layers, in order:
 *   1. ENV-GUARD (`runtimeGuardResponse(..., "write")`) — chặn ghi khi runtime
 *      không phải production thật.
 *   2. Session: JWT **+ DB state** (`session_version`, `is_active`), nên admin
 *      bị tắt / đổi mật khẩu / xoá mất quyền ngay, không đợi JWT hết hạn.
 *   3. Scope: catalog (coin/narrative) chỉ admin; watchlist theo user.
 *
 * File này chạy Node runtime (import `pg`), KHÔNG import từ middleware.
 */

import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { adminUsers, users } from "@/db/schema";
import { SESSION_COOKIE, verifySession, type SessionPayload } from "./session";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import { getUserAuthEnabled } from "./store";

/**
 * Verify a session JWT *and* the current DB row: tài khoản còn active và
 * `ver` trong token khớp `session_version`. Bất kỳ sai lệch nào → null.
 */
export async function verifySessionStrict(
  token: string | null | undefined
): Promise<SessionPayload | null> {
  const session = await verifySession(token);
  if (!session || !session.username) return null;

  if (session.sub === "admin") {
    const [row] = await db
      .select({
        id: adminUsers.id,
        isActive: adminUsers.isActive,
        ver: adminUsers.sessionVersion,
      })
      .from(adminUsers)
      .where(eq(adminUsers.username, session.username))
      .limit(1);
    if (!row || !row.isActive || (session.ver ?? 0) !== row.ver) return null;
    return { ...session, uid: row.id, ver: row.ver };
  }

  const [row] = await db
    .select({ id: users.id, isActive: users.isActive, ver: users.sessionVersion })
    .from(users)
    .where(eq(users.username, session.username))
    .limit(1);
  if (!row || !row.isActive || (session.ver ?? 0) !== row.ver) return null;
  return { ...session, uid: row.id, ver: row.ver };
}

/** Session cookie của request, đã đối chiếu DB. */
export async function strictSessionFromRequest(
  request: NextRequest
): Promise<SessionPayload | null> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  return verifySessionStrict(token);
}

/**
 * Tên người thao tác để ghi vào `admin_audit_log.actor`. Dùng session đã đối
 * chiếu DB; không có session (test, CLI) mới fallback về "admin".
 */
export async function actorFromRequest(request: NextRequest): Promise<string> {
  const session = await strictSessionFromRequest(request).catch(() => null);
  return session?.username || session?.displayName || "admin";
}

/**
 * Guard cho route ghi **catalog** (coin/narrative): ENV-GUARD + admin session.
 * Trả `NextResponse` khi bị chặn, `null` khi được phép.
 */
export async function authorizeCatalogWrite(
  request: NextRequest
): Promise<NextResponse | null> {
  const blocked = runtimeGuardResponse(request, "write");
  if (blocked) return blocked;

  const session = await strictSessionFromRequest(request).catch(() => null);
  if (session?.sub === "admin") return null;

  return NextResponse.json(
    { success: false, error: "Unauthorized — admin session required." },
    { status: 401, headers: { "cache-control": "no-store" } }
  );
}

/** Scope đọc watchlist: user id khi có phiên user, null = danh sách chung. */
export async function watchlistReadScope(request: NextRequest): Promise<number | null> {
  const session = await strictSessionFromRequest(request).catch(() => null);
  return session?.sub === "user" ? session.uid ?? null : null;
}

export type WatchlistScope =
  | { ok: true; userId: number | null }
  | { ok: false; response: NextResponse };

/**
 * Guard cho watchlist:
 *   - có user session hợp lệ  → ghi vào danh sách của chính user đó;
 *   - auth đang BẬT mà không có session → 401;
 *   - auth TẮT (chế độ dashboard công khai) → danh sách chung (userId null).
 * Admin session khi auth bật cũng được ghi vào danh sách chung.
 */
export async function authorizeWatchlistWrite(
  request: NextRequest
): Promise<WatchlistScope> {
  const blocked = runtimeGuardResponse(request, "write");
  if (blocked) return { ok: false, response: blocked };

  const session = await strictSessionFromRequest(request).catch(() => null);
  if (session?.sub === "user" && session.uid) {
    return { ok: true, userId: session.uid };
  }
  if (session?.sub === "admin") return { ok: true, userId: null };

  const authEnabled = await getUserAuthEnabled().catch(() => false);
  if (authEnabled) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: "Unauthorized — login required." },
        { status: 401, headers: { "cache-control": "no-store" } }
      ),
    };
  }
  return { ok: true, userId: null };
}
