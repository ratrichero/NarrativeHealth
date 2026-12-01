import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { getDashboardData } from "@/lib/dashboard/get-dashboard-data";
import { getHealthStatus } from "@/lib/utils";
import { coinUrl } from "@/lib/seo-urls";
import type { DashboardData } from "@/types";

export const dynamic = "force-dynamic";

interface ReportPageProps {
  params: Promise<{ date: string }>;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function generateMetadata({ params }: ReportPageProps): Promise<Metadata> {
  const { date } = await params;
  const valid = isIsoDate(date);
  const title = valid ? `Bản in ngày ${date} — Crypto Narrative Health` : "Bản in ngày — Crypto Narrative Health";
  return {
    title,
    description: valid
      ? `Báo cáo công khai ngày ${date}: sức khoẻ narrative, coin mạnh/yếu nhất.`
      : "Báo cáo công khai theo ngày.",
    openGraph: { title, type: "article" },
  };
}

function scoreTone(score: number): string {
  return score >= 70 ? "text-green-400" : score >= 50 ? "text-amber-400" : "text-red-400";
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { date } = await params;
  if (!isIsoDate(date)) notFound();

  // Dùng chung loader với dashboard (date cố định) thay vì query trùng lặp.
  let report: DashboardData | undefined;
  try {
    report = await getDashboardData({ date });
  } catch (error) {
    console.error("Daily report error:", error);
  }
  if (!report) notFound();

  if (!report.narratives.some((narrative) => narrative.healthScore != null)) notFound();

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="h-4 w-4" /> Về dashboard
        </Link>
        <h1 className="text-2xl font-bold text-white mt-2">Bản in ngày {report.dataAsOf ?? date}</h1>
        <p className="text-slate-400 text-sm">
          Ảnh chụp dữ liệu công khai của ngày này — dùng để đối chiếu, không thay đổi theo dữ liệu
          mới. Pick của ngày xem tại{" "}
          <Link href="/track-record" className="text-cyan-400 hover:text-cyan-300 underline">
            track record
          </Link>
          .
        </p>
      </div>

      <section>
        <h2 className="text-lg font-semibold text-white mb-3">Narratives</h2>
        <Card>
          <CardContent className="divide-y divide-slate-800 p-0">
            {report.narratives.map((narrative) => (
              <div key={narrative.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <Link
                  href={`/narrative/${narrative.id}`}
                  className="text-sm text-slate-200 hover:text-cyan-300"
                >
                  {narrative.name}
                </Link>
                <div className="flex items-center gap-4 text-sm">
                  {narrative.avgConfidence != null && (
                    <span className="text-xs text-slate-500">
                      tin cậy {Math.round(narrative.avgConfidence)}%
                    </span>
                  )}
                  {narrative.scoreChange != null && narrative.scoreChange !== 0 && (
                    <span className={narrative.scoreChange > 0 ? "text-green-400" : "text-red-400"}>
                      {narrative.scoreChange > 0 ? "▲" : "▼"}{" "}
                      {Math.abs(narrative.scoreChange).toFixed(1)}
                    </span>
                  )}
                  <span
                    className={`font-mono ${
                      narrative.healthScore != null ? scoreTone(narrative.healthScore) : "text-slate-500"
                    }`}
                  >
                    {narrative.healthScore != null
                      ? `${narrative.healthScore.toFixed(0)} · ${getHealthStatus(narrative.healthScore)}`
                      : "No data"}
                  </span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[
          { title: "Strongest Coins", rows: report.topMovers, Icon: TrendingUp, tone: "text-green-500" },
          { title: "Weakest Coins", rows: report.weakestCoins, Icon: TrendingDown, tone: "text-red-500" },
        ].map(({ title, rows, Icon, tone }) => (
          <Card key={title}>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Icon className={`h-5 w-5 ${tone}`} />
                <CardTitle>{title}</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {rows.length === 0 && <p className="text-sm text-slate-500">No data available</p>}
              {rows.map((coin) => (
                <Link
                  key={coin.id}
                  href={coinUrl(coin.id, coin.symbol)}
                  className="flex items-center justify-between rounded-lg bg-slate-800/50 px-3 py-2 hover:bg-slate-800"
                >
                  <span className="text-sm text-white">{coin.symbol}</span>
                  <span className="flex items-center gap-3 text-sm">
                    <span className={`font-mono ${scoreTone(coin.healthScore)}`}>
                      {coin.healthScore.toFixed(0)}
                    </span>
                    <span
                      className={
                        coin.scoreChange < 0 ? "text-red-400" : "text-green-400"
                      }
                    >
                      {coin.scoreChange > 0 ? "+" : ""}
                      {coin.scoreChange.toFixed(1)}
                    </span>
                  </span>
                </Link>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
