"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { HealthBadge } from "@/components/HealthBadge";
import { SignalBadge } from "@/components/SignalBadge";
import { ScoreChange } from "@/components/ScoreChange";
import { ConfidenceBadge } from "@/components/ConfidenceBadge";
import { Star, Trash2, AlertCircle, Share2 } from "lucide-react";
import type { WatchlistItem } from "@/types";
import { coinUrl } from "@/lib/seo-urls";

async function fetchWatchlist(): Promise<WatchlistItem[]> {
  const response = await fetch("/api/watchlist");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function removeFromWatchlist(id: number): Promise<void> {
  const response = await fetch(`/api/watchlist/${id}`, {
    method: "DELETE",
  });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
}

async function createShareLink(): Promise<{ url: string; expiresAt: string }> {
  const response = await fetch("/api/watchlist/share", { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return {
    url: `${window.location.origin}${data.data.url}`,
    expiresAt: data.data.expiresAt,
  };
}

export function WatchlistClient() {
  const queryClient = useQueryClient();
  const [shareLink, setShareLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);

  // Trang server chỉ render component này sau khi đã xác nhận admin session.
  const { data: watchlist, isLoading, error } = useQuery({
    queryKey: ["watchlist"],
    queryFn: fetchWatchlist,
  });

  const removeMutation = useMutation({
    mutationFn: removeFromWatchlist,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
    },
  });

  const shareMutation = useMutation({
    mutationFn: createShareLink,
    onSuccess: setShareLink,
  });

  async function copyShareLink() {
    if (!shareLink) return;
    await navigator.clipboard.writeText(shareLink.url).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500" />
      </div>
    );
  }

  if (error) {
    const expired = (error as Error).message === "Unauthorized";
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
        <AlertCircle className="h-12 w-12 text-red-500 mb-4" />
        <h2 className="text-xl font-semibold text-white mb-2">
          {expired ? "Phiên admin đã hết hạn" : "Failed to load watchlist"}
        </h2>
        <p className="text-slate-400 mb-4">
          {expired ? "Đăng nhập lại để tiếp tục xem watchlist." : (error as Error).message}
        </p>
        {expired && (
          <Link
            href="/admin/login?returnTo=/watchlist"
            className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg transition-colors"
          >
            Đăng nhập admin
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Star className="h-6 w-6 text-yellow-500" />
          <h1 className="text-2xl font-bold text-white">Watchlist</h1>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => shareMutation.mutate()}
          disabled={shareMutation.isPending}
        >
          <Share2 className="h-4 w-4 mr-2" />
          {shareMutation.isPending ? "Đang tạo…" : "Tạo link chia sẻ"}
        </Button>
      </div>

      {shareLink && (
        <div className="rounded-lg border border-cyan-900/50 bg-cyan-950/20 px-3 py-2 text-xs text-slate-300">
          <p className="mb-1 text-slate-400">
            Link chỉ đọc, hết hạn {new Date(shareLink.expiresAt).toLocaleString("vi-VN")}:
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all text-cyan-300">{shareLink.url}</code>
            <Button variant="ghost" size="sm" onClick={copyShareLink}>
              {copied ? "Đã copy" : "Copy"}
            </Button>
          </div>
        </div>
      )}

      {removeMutation.isError && (
        <p className="text-sm text-red-400">
          Không xoá được — phiên admin có thể đã hết hạn. Tải lại trang và đăng nhập lại.
        </p>
      )}

      <Card>
        <CardContent className="p-0">
          {!watchlist || watchlist.length === 0 ? (
            <div className="text-center py-12">
              <Star className="h-12 w-12 text-slate-600 mx-auto mb-4" />
              <p className="text-slate-400 mb-2">Your watchlist is empty</p>
              <p className="text-slate-500 text-sm">
                Add coins from the dashboard or coin pages
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto -mx-4 px-4">
              <table className="w-full text-xs min-w-[520px] sm:min-w-0">
                <thead className="text-xs text-slate-500 uppercase tracking-wider">
                  <tr className="border-b border-slate-800">
                    <th className="text-left pb-2 pr-3">Coin</th>
                    <th className="text-center pb-2 pr-2">Health</th>
                    <th className="text-center pb-2 pr-2">Change</th>
                    <th className="text-center pb-2 pr-2">Signal</th>
                    <th className="text-center pb-2 pr-2">Pick mở</th>
                    <th className="text-center pb-2 pr-2">Confidence</th>
                    <th className="text-left pb-2 pr-2">Note</th>
                    <th className="text-right pb-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {watchlist.map((item) => (
                    <tr
                      key={item.id}
                      className="border-b border-slate-800/50 hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2.5 pr-3">
                        <Link
                          href={coinUrl(item.coinId, item.symbol)}
                          className="flex items-center gap-2 hover:text-cyan-400 transition-colors"
                        >
                          <span className="font-medium text-white text-sm">{item.symbol}</span>
                          <span className="text-[10px] text-slate-500 truncate ml-1">{item.name}</span>
                        </Link>
                      </td>
                      <td className="py-2.5 pr-2 text-center">
                        <HealthBadge status={item.status} score={item.healthScore || undefined} />
                      </td>
                      <td className="py-2.5 pr-2 text-center">
                        <ScoreChange change={item.scoreChange} />
                      </td>
                      <td className="py-2.5 pr-2 text-center">
                        <SignalBadge signal={item.signal} />
                      </td>
                      <td className="py-2.5 pr-2 text-center">
                        {item.pendingPick ? (
                          <span
                            className={
                              item.pendingPick.direction === "BULLISH"
                                ? "text-green-400 text-xs whitespace-nowrap"
                                : "text-red-400 text-xs whitespace-nowrap"
                            }
                            title={`Mở từ ${item.pendingPick.dataDate} · ${item.pendingPick.daysOpen} ngày`}
                          >
                            {item.pendingPick.direction === "BULLISH" ? "LONG" : "SHORT"}
                            {item.pendingPick.pnlPct != null &&
                              ` · ${item.pendingPick.pnlPct > 0 ? "+" : ""}${item.pendingPick.pnlPct}%`}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-2 text-center">
                        <ConfidenceBadge confidence={item.confidenceScore} />
                      </td>
                      <td className="py-2.5 pr-2">
                        <span className="text-xs text-slate-400 truncate block">{item.note || "-"}</span>
                      </td>
                      <td className="py-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeMutation.mutate(item.id)}
                          disabled={removeMutation.isPending}
                          className="h-8 w-8 p-0"
                        >
                          <Trash2 className="h-4 w-4 text-red-500" />
                        </Button>
                      </td>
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
