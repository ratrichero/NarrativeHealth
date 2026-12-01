import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isAdminRequest, unauthorizedResponse } from "@/lib/auth/admin-guard";
import { verifySession, SESSION_COOKIE } from "@/lib/auth/session";
import { recordProductEvent } from "@/lib/events/product-events";
import { createWatchlistShare } from "@/lib/watchlist/share";

export const dynamic = "force-dynamic";

/** POST — admin tạo link đọc-only, có hạn 7 ngày. */
export async function POST() {
  try {
    if (!(await isAdminRequest())) return unauthorizedResponse();

    const cookieStore = await cookies();
    const session = await verifySession(cookieStore.get(SESSION_COOKIE)?.value);
    const share = await createWatchlistShare(session?.username ?? null);
    await recordProductEvent("watchlist_share_created");

    return NextResponse.json(
      {
        success: true,
        data: {
          id: share.id,
          url: `/watchlist/share/${share.token}`,
          expiresAt: share.expiresAt,
        },
      },
      { status: 201, headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/watchlist/share]", error);
    return NextResponse.json(
      { success: false, error: "Failed to create share link" },
      { status: 500 }
    );
  }
}
