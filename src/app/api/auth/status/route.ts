/**
 * AUTH-01 — Who am I + global auth toggle status. Used by pages to know
 * whether to show admin UI and whether user-login mode is ON.
 */

import { NextRequest, NextResponse } from "next/server";
import { verifySession, SESSION_COOKIE } from "@/lib/auth/session";
import { getUserAuthEnabled, countActiveAdmins } from "@/lib/auth/store";
import { logError } from "@/lib/obs/redact";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    // AUTH-HARDEN: không còn trả `adminCount` (chỉ điểm cho kẻ tấn công biết
    // lúc DB trống để chiếm bootstrap). UI chỉ cần biết CÓ phải chế độ
    // bootstrap hay không.
    const [session, authEnabled, activeAdmins] = await Promise.all([
      verifySession(token),
      getUserAuthEnabled(),
      countActiveAdmins(),
    ]);
    return NextResponse.json({
      success: true,
      data: {
        authEnabled,
        bootstrapRequired: activeAdmins === 0,
        session: session
          ? { sub: session.sub, username: session.username, displayName: session.displayName }
          : null,
      },
    });
  } catch (error) {
    logError("[GET /api/auth/status] Error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to read auth status" },
      { status: 500 }
    );
  }
}
