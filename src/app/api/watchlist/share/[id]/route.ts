import { NextResponse } from "next/server";
import { isAdminRequest, unauthorizedResponse } from "@/lib/auth/admin-guard";
import { revokeWatchlistShare } from "@/lib/watchlist/share";

export const dynamic = "force-dynamic";

/** DELETE — thu hồi link chia sẻ (id lấy từ response tạo link nếu cần). */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!(await isAdminRequest())) return unauthorizedResponse();
    const { id } = await params;
    const shareId = Number.parseInt(id, 10);
    if (!Number.isInteger(shareId) || shareId <= 0) {
      return NextResponse.json({ success: false, error: "Invalid id" }, { status: 400 });
    }
    const revoked = await revokeWatchlistShare(shareId);
    if (!revoked) {
      return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[DELETE /api/watchlist/share/[id]]", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke share link" },
      { status: 500 }
    );
  }
}
