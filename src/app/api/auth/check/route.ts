/**
 * AUTH-REVOKE — Endpoint nội bộ để Edge middleware kiểm tra phiên còn hiệu lực
 * theo DB (`session_version`, `is_active`). Edge không có driver Postgres nên
 * middleware hỏi route này qua loopback, giống pattern `/api/auth/mode`.
 *
 * Chỉ trả boolean + sub — không PII, không ghi gì. Không có cookie / token hỏng
 * / tài khoản bị tắt / version lệch → 401.
 */

import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { verifySessionStrict } from "@/lib/auth/guard";
import { logError } from "@/lib/obs/redact";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function GET(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  try {
    const session = await verifySessionStrict(token);
    if (!session) {
      return NextResponse.json({ valid: false }, { status: 401, headers: NO_STORE });
    }
    return NextResponse.json(
      { valid: true, sub: session.sub, username: session.username ?? null },
      { headers: NO_STORE }
    );
  } catch (error) {
    logError("[GET /api/auth/check]", error);
    return NextResponse.json(
      { valid: false, error: "Session check failed" },
      { status: 503, headers: NO_STORE }
    );
  }
}
