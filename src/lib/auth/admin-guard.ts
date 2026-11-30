/**
 * Chặn route ngoài `/api/admin/*` bằng admin session.
 *
 * Bảng `watchlists` không có `userId`, nên dữ liệu là của chủ hệ thống chứ
 * không phải của từng user — chỉ admin mới được đọc/ghi. Middleware không phủ
 * `/api/watchlist`, vì vậy route tự verify cookie ở đây.
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "./session";

export async function isAdminRequest(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const session = await verifySession(cookieStore.get(SESSION_COOKIE)?.value);
    return session?.sub === "admin";
  } catch {
    return false;
  }
}

export function unauthorizedResponse(): NextResponse {
  return NextResponse.json(
    { success: false, error: "Unauthorized" },
    { status: 401, headers: { "cache-control": "no-store" } }
  );
}
