/**
 * Chặn route ngoài `/api/admin/*` bằng admin session.
 *
 * Bảng `watchlists` không có `userId`, nên dữ liệu là của chủ hệ thống chứ
 * không phải của từng user — chỉ admin mới được đọc/ghi. Middleware không phủ
 * `/api/watchlist`, vì vậy route tự verify cookie ở đây.
 *
 * JWT sống tới 24h; kiểm tra thêm `admin_users.is_active` để admin bị vô hiệu
 * hoá mất quyền ngay, không phải chờ token hết hạn. Fail-closed nếu DB lỗi.
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { adminUsers } from "@/db/schema";
import { SESSION_COOKIE, verifySession } from "./session";

export async function isAdminRequest(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const session = await verifySession(cookieStore.get(SESSION_COOKIE)?.value);
    if (session?.sub !== "admin" || !session.username) return false;

    const [admin] = await db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(and(eq(adminUsers.username, session.username), eq(adminUsers.isActive, true)))
      .limit(1);
    return Boolean(admin);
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
