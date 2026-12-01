import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Star } from "lucide-react";
import { Card, CardContent } from "@/components/ui/Card";
import { getWatchlistItems } from "@/lib/watchlist/items";
import { resolveWatchlistShare } from "@/lib/watchlist/share";
import { formatDateTime } from "@/lib/utils";
import { coinUrl } from "@/lib/seo-urls";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Watchlist (chia sẻ) — Narrative Health",
  robots: { index: false, follow: false },
};

export default async function SharedWatchlistPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const share = await resolveWatchlistShare(token);
  if (!share) notFound();

  const items = await getWatchlistItems();

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Star className="h-6 w-6 text-yellow-500" />
        <div>
          <h1 className="text-2xl font-bold text-white">Watchlist (chỉ đọc)</h1>
          <p className="text-xs text-slate-500">
            Link chia sẻ hết hạn {formatDateTime(share.expiresAt.toISOString())} · không thể chỉnh sửa.
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {items.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-400">
              Watchlist hiện đang trống.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b border-slate-800">
                    <th className="text-left font-medium px-4 py-2">Coin</th>
                    <th className="text-center font-medium px-4 py-2">Health</th>
                    <th className="text-center font-medium px-4 py-2">Đổi</th>
                    <th className="text-center font-medium px-4 py-2">Pick mở</th>
                    <th className="text-left font-medium px-4 py-2">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id} className="border-b border-slate-800/60">
                      <td className="px-4 py-2.5">
                        <Link
                          href={coinUrl(item.coinId, item.symbol)}
                          className="text-white font-medium hover:text-cyan-400"
                        >
                          {item.symbol}
                        </Link>
                        <span className="ml-2 text-[10px] text-slate-500">{item.name}</span>
                      </td>
                      <td className="px-4 py-2.5 text-center text-slate-300">
                        {item.healthScore ?? "—"}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-center ${
                          (item.scoreChange ?? 0) > 0
                            ? "text-green-400"
                            : (item.scoreChange ?? 0) < 0
                              ? "text-red-400"
                              : "text-slate-500"
                        }`}
                      >
                        {item.scoreChange == null
                          ? "—"
                          : `${item.scoreChange > 0 ? "+" : ""}${item.scoreChange}`}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {item.pendingPick ? (
                          <span
                            className={
                              item.pendingPick.direction === "BULLISH"
                                ? "text-green-400 text-xs"
                                : "text-red-400 text-xs"
                            }
                          >
                            {item.pendingPick.direction === "BULLISH" ? "LONG" : "SHORT"}
                            {item.pendingPick.pnlPct != null &&
                              ` · ${item.pendingPick.pnlPct > 0 ? "+" : ""}${item.pendingPick.pnlPct}%`}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-600">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-400">{item.note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
