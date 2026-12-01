import Link from "next/link";
import { Lock } from "lucide-react";
import { isAdminRequest } from "@/lib/auth/admin-guard";
import { recordProductEvent } from "@/lib/events/product-events";
import { WatchlistClient } from "./watchlist-client";

export const dynamic = "force-dynamic";

export default async function WatchlistPage() {
  if (!(await isAdminRequest())) {
    // ADR-0001 trigger: nhu cầu thật với watchlist thể hiện ở lượt bị chặn.
    await recordProductEvent("watchlist_gate_view");
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
        <Lock className="h-12 w-12 text-amber-400 mb-4" />
        <h2 className="text-xl font-semibold text-white mb-2">Watchlist chỉ dành cho admin</h2>
        <p className="text-slate-400 mb-4 max-w-md">
          Watchlist dùng chung một bộ dữ liệu, không tách theo tài khoản — nên chỉ admin được
          xem để tránh lộ danh sách cho khách.
        </p>
        <Link
          href="/admin/login?returnTo=/watchlist"
          className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg transition-colors"
        >
          Đăng nhập admin
        </Link>
      </div>
    );
  }

  await recordProductEvent("watchlist_view");
  return <WatchlistClient />;
}
