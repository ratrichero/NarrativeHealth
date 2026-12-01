"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/Card";
import { NarrativeCard } from "@/components/NarrativeCard";
import { SourceStatusBar } from "@/components/SourceStatusBar";
import { RefreshButton } from "@/components/RefreshButton";
import { TopRecommendations } from "@/components/TopRecommendations";
import { HealthBadge } from "@/components/HealthBadge";
import { ScoreChange } from "@/components/ScoreChange";
import { formatDateTime, getHealthStatus } from "@/lib/utils";
import { coinUrl } from "@/lib/seo-urls";
import {
  TrendingUp,
  TrendingDown,
  AlertCircle,
  Activity,
  ArrowRight,
  Layers,
  Newspaper,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import type { DashboardData, DashboardDigestItem } from "@/types";

async function fetchDashboard(): Promise<DashboardData> {
  const response = await fetch("/api/dashboard");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

function Digest({ items }: { items: DashboardDigestItem[] }) {
  if (items.length === 0) return null;
  const iconFor = (kind: DashboardDigestItem["kind"]) =>
    kind === "cluster" ? Layers : kind === "catalyst" ? Newspaper : Activity;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Hôm nay có gì đổi</CardTitle>
        <p className="text-xs text-slate-500 mt-1">
          Thay đổi đáng chú ý nhất của ngày dữ liệu — bấm để xem chi tiết.
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
        {items.map((item, index) => {
          const Icon = iconFor(item.kind);
          return (
            <Link
              key={`${item.kind}-${index}`}
              href={item.href}
              className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm text-slate-300 hover:bg-slate-800/60 hover:text-white"
            >
              <Icon className="h-4 w-4 text-cyan-400 mt-0.5 shrink-0" />
              <span className="leading-relaxed">{item.text}</span>
            </Link>
          );
        })}
      </CardContent>
    </Card>
  );
}

function OpenPicks({
  picks,
  anomalies,
  outcomes,
}: {
  picks: NonNullable<DashboardData["openPicks"]>;
  anomalies: number;
  outcomes?: DashboardData["openPickOutcomes"];
}) {
  if (picks.length === 0 && anomalies === 0) return null;
  const fmt = (n: number | null) =>
    n == null ? "—" : n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toFixed(6);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pick chưa chốt (PENDING)</CardTitle>
        <p className="text-xs text-slate-500 mt-1">
          Pick có setup, chưa được backtest chốt trong 14 ngày gần nhất — TP1/SL có thể đã bị chạm;
          chỉ chốt khi job backtest chạy. Giá hiện tại so với entry, TP1 và SL. Dấu ⚠ là biến động
          ≥25%: kiểm tra lại dữ liệu giá trước khi tin.
        </p>
      </CardHeader>
      {outcomes && outcomes.total > 0 && (
        <div className="mx-4 mb-2 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-xs text-slate-400">
          14 ngày qua đã chốt <strong className="text-slate-200">{outcomes.total}</strong> pick:{" "}
          <span className="text-green-400">TP1 {outcomes.tp1}</span> ·{" "}
          <span className="text-green-400">TP2 {outcomes.tp2}</span> ·{" "}
          <span className="text-red-400">SL {outcomes.sl}</span> ·{" "}
          <span className="text-slate-400">hết hạn {outcomes.expired}</span>
        </div>
      )}
      <CardContent className="p-0">
        {picks.length === 0 ? (
          <p className="px-4 py-3 text-sm text-slate-500">
            Không có pick nào có giá đủ tin cậy để hiển thị.
          </p>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr className="border-b border-slate-800">
                <th className="text-left font-medium px-4 py-2">Coin</th>
                <th className="text-left font-medium px-4 py-2">Entry → nay</th>
                <th className="text-right font-medium px-4 py-2">Lãi/lỗ so entry</th>
                <th className="text-right font-medium px-4 py-2">TP1</th>
                <th className="text-right font-medium px-4 py-2">SL</th>
                <th className="text-right font-medium px-4 py-2">Còn</th>
              </tr>
            </thead>
            <tbody>
              {picks.map((pick) => (
                <tr key={`${pick.dataDate}-${pick.symbol}`} className="border-b border-slate-800/60">
                  <td className="px-4 py-2">
                    <span className="text-white font-medium">{pick.symbol}</span>
                    <span
                      className={`ml-2 text-[10px] font-bold ${
                        pick.direction === "BULLISH" ? "text-green-400" : "text-red-400"
                      }`}
                    >
                      {pick.direction === "BULLISH" ? "LONG" : "SHORT"}
                    </span>
                  </td>
                  <td className="px-4 py-2 font-mono text-slate-400">
                    {fmt(pick.entryMid)} → {fmt(pick.currentPrice)}
                  </td>
                  <td
                    className={`px-4 py-2 text-right font-mono ${
                      pick.pnlPct == null
                        ? "text-slate-500"
                        : pick.largeMove
                          ? "text-amber-400"
                          : pick.pnlPct > 0
                            ? "text-green-400"
                            : pick.pnlPct < 0
                              ? "text-red-400"
                              : "text-slate-400"
                    }`}
                  >
                    {pick.pnlPct == null
                      ? "—"
                      : `${pick.pnlPct > 0 ? "+" : ""}${pick.pnlPct}%`}
                    {pick.largeMove && (
                      <span
                        className="ml-1"
                        title="Biến động ≥25% trong ≤14 ngày — có thể do đổi đơn vị giá; kiểm tra trước khi tin."
                      >
                        ⚠
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-green-300">
                    {pick.tp1Pct == null ? "—" : `${pick.tp1Pct > 0 ? "+" : ""}${pick.tp1Pct}%`}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-red-300">
                    {pick.slPct == null ? "—" : `${pick.slPct > 0 ? "+" : ""}${pick.slPct}%`}
                  </td>
                  <td
                    className={`px-4 py-2 text-right ${pick.expiresInDays <= 2 ? "text-amber-400" : "text-slate-500"}`}
                    title={`Mở ${pick.daysOpen} ngày trước`}
                  >
                    {pick.expiresInDays === 0 ? "hết hạn" : `${pick.expiresInDays} ngày`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
        {anomalies > 0 && (
          <p className="border-t border-slate-800 px-4 py-2 text-xs text-amber-400">
            Ẩn {anomalies} pick vì giá hiện tại lệch bất thường so với entry (có thể do đổi đơn
            vị giá) — không hiển thị để tránh gây hiểu nhầm.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export function DashboardView({ initialDashboard }: { initialDashboard: DashboardData }) {
  const queryClient = useQueryClient();
  const {
    data: dashboard,
    error,
    refetch,
  } = useQuery({
    queryKey: ["dashboard"],
    queryFn: fetchDashboard,
    initialData: initialDashboard,
    initialDataUpdatedAt: Date.parse(initialDashboard.lastUpdate),
    // SSR-STALE: dữ liệu vừa render từ server phải được coi là còn tươi ít nhất
    // 1 phút, nếu không react-query coi staleTime mặc định = 0 và refetch toàn
    // bộ dashboard ngay khi mount — vô hiệu hoá lợi ích của SSR.
    staleTime: 60 * 1000,
    // DASH-AUTO-REFRESH: dashboard thường được mở cả ngày (tab để qua đêm).
    // Khi scheduler 6h sáng ghi dữ liệu ngày mới, tab cũ phải tự bắt kịp thay
    // vì chờ người dùng F5 — poll nhẹ 5 phút/lần.
    refetchInterval: 5 * 60 * 1000,
  });

  // RefreshButton chạy pipeline đầy đủ → mọi section đổi dữ liệu. Invalidate
  // toàn bộ (dashboard + top-recommendations + …) thay vì chỉ query dashboard.
  const refreshAll = () => queryClient.invalidateQueries();

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
        <AlertCircle className="h-12 w-12 text-red-500 mb-4" />
        <h2 className="text-xl font-semibold text-white mb-2">Failed to load dashboard</h2>
        <p className="text-slate-400 mb-4">{(error as Error).message}</p>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-2 px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg transition-colors"
        >
          <RefreshCw className="h-4 w-4" /> Thử lại
        </button>
      </div>
    );
  }

  const dataAsOf = dashboard.dataAsOf ?? dashboard.date;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Morning Report</h1>
          <p className="text-slate-400">
            {formatDateTime(dashboard.lastUpdate)} • {dashboard.date}
          </p>
          {dashboard.dataIsStale && dashboard.dataAsOf && (
            <p className="text-xs text-amber-400 mt-1">
              Showing latest available data (as of {dashboard.dataAsOf}). Today&apos;s refresh has
              not run yet.
            </p>
          )}
          <Link
            href={`/report/${dataAsOf}`}
            className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300 mt-1"
          >
            Bản in ngày {dataAsOf} <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <SourceStatusBar sourceStatus={dashboard.sourceStatus} />
          <RefreshButton onRefreshComplete={refreshAll} />
        </div>
      </div>

      <Digest items={dashboard.digest ?? []} />

      <TopRecommendations />

      <OpenPicks
        picks={dashboard.openPicks ?? []}
        anomalies={dashboard.openPicksAnomalies ?? 0}
        outcomes={dashboard.openPickOutcomes}
      />

      <Link href="/track-record" className="group block">
        <Card hover className="border-cyan-900/50 bg-gradient-to-r from-cyan-950/40 to-slate-900/40">
          <CardContent className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-5">
            <div className="flex items-start gap-3">
              <Activity className="h-5 w-5 text-cyan-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-semibold text-white">Track Record công khai</div>
                <p className="text-sm text-slate-400">
                  Hiệu quả thật của các pick đã chốt — net R sau phí &amp; slippage, win rate kèm
                  khoảng tin cậy 95%, max drawdown và so với BTC buy &amp; hold.
                </p>
              </div>
            </div>
            <span className="text-cyan-400 text-sm font-medium group-hover:text-cyan-300 whitespace-nowrap shrink-0">
              Xem track record →
            </span>
          </CardContent>
        </Card>
      </Link>

      <section>
        <h2 className="text-lg font-semibold text-white mb-4">Narratives</h2>
        {dashboard.narratives.length === 0 ? (
          <Card>
            <CardContent className="text-center py-12">
              <p className="text-slate-400 mb-4">No narratives found.</p>
              <Link href="/admin" className="text-cyan-400 hover:text-cyan-300 underline">
                Go to Admin to seed data
              </Link>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {dashboard.narratives.map((narrative) => (
              <NarrativeCard key={narrative.id} narrative={narrative} />
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-green-500" />
              <CardTitle>Strongest Coins</CardTitle>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Xếp theo điểm health giảm dần — cùng điểm thì coin tăng nhiều hơn đứng trên. Dữ liệu
              ngày {dataAsOf}.
            </p>
          </CardHeader>
          <CardContent>
            {dashboard.topMovers.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No data available</p>
            ) : (
              <div className="space-y-3">
                {dashboard.topMovers.map((coin) => (
                  <Link
                    key={coin.id}
                    href={coinUrl(coin.id, coin.symbol)}
                    className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-800/50 hover:bg-slate-800 transition-colors min-w-0"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium text-white truncate">{coin.symbol}</span>
                      {coin.watchOnly && (
                        <span
                          className="shrink-0 rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400"
                          title="Coin này không phải tín hiệu BULLISH thật — chỉ là tương đối mạnh nhất trong thị trường hiện tại"
                        >
                          Watch only
                        </span>
                      )}
                      <HealthBadge
                        status={getHealthStatus(coin.healthScore)}
                        score={coin.healthScore}
                      />
                    </div>
                    <ScoreChange change={coin.scoreChange} />
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <TrendingDown className="h-5 w-5 text-red-500" />
              <CardTitle>Weakest Coins</CardTitle>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Xếp theo điểm health thấp dần — cùng điểm thì coin giảm nhiều hơn đứng trên. Dữ liệu
              ngày {dataAsOf}.
            </p>
          </CardHeader>
          <CardContent>
            {dashboard.weakestCoins.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No data available</p>
            ) : (
              <div className="space-y-3">
                {dashboard.weakestCoins.map((coin) => (
                  <Link
                    key={coin.id}
                    href={coinUrl(coin.id, coin.symbol)}
                    className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-800/50 hover:bg-slate-800 transition-colors min-w-0"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium text-white truncate">{coin.symbol}</span>
                      {coin.watchOnly && (
                        <span
                          className="shrink-0 rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400"
                          title="Coin này không phải tín hiệu BEARISH thật — chỉ là tương đối yếu nhất trong thị trường hiện tại"
                        >
                          Watch only
                        </span>
                      )}
                      <HealthBadge
                        status={getHealthStatus(coin.healthScore)}
                        score={coin.healthScore}
                      />
                    </div>
                    <ScoreChange change={coin.scoreChange} />
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
