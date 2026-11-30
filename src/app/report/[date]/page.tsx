import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { getDailyReport, isValidReportDate } from "@/lib/dashboard/daily-report";
import { getHealthStatus } from "@/lib/utils";
import { coinUrl } from "@/lib/seo-urls";

export const dynamic = "force-dynamic";

interface ReportPageProps {
  params: Promise<{ date: string }>;
}

export async function generateMetadata({ params }: ReportPageProps): Promise<Metadata> {
  const { date } = await params;
  const title = `Bản in ngày ${date} — Crypto Narrative Health`;
  return {
    title,
    description: `Báo cáo công khai ngày ${date}: sức khoẻ narrative, coin mạnh/yếu nhất và các pick đã lưu.`,
    openGraph: { title, type: "article" },
  };
}

function scoreTone(score: number): string {
  return score >= 70 ? "text-green-400" : score >= 50 ? "text-amber-400" : "text-red-400";
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { date } = await params;
  if (!isValidReportDate(date)) notFound();

  const report = await getDailyReport(date);
  if (!report) notFound();

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="h-4 w-4" /> Về dashboard
        </Link>
        <h1 className="text-2xl font-bold text-white mt-2">Bản in ngày {report.date}</h1>
        <p className="text-slate-400 text-sm">
          Ảnh chụp dữ liệu công khai của ngày này — dùng để đối chiếu, không thay đổi theo dữ liệu
          mới.
        </p>
      </div>

      <section>
        <h2 className="text-lg font-semibold text-white mb-3">Narratives</h2>
        <Card>
          <CardContent className="divide-y divide-slate-800 p-0">
            {report.narratives.map((narrative) => (
              <div
                key={narrative.id}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <Link
                  href={`/narrative/${narrative.id}`}
                  className="text-sm text-slate-200 hover:text-cyan-300"
                >
                  {narrative.name}
                </Link>
                <div className="flex items-center gap-4 text-sm">
                  {narrative.avgConfidence != null && (
                    <span className="text-xs text-slate-500">
                      tin cậy {Math.round(narrative.avgConfidence * 100)}%
                    </span>
                  )}
                  {narrative.scoreChange != null && narrative.scoreChange !== 0 && (
                    <span
                      className={narrative.scoreChange > 0 ? "text-green-400" : "text-red-400"}
                    >
                      {narrative.scoreChange > 0 ? "▲" : "▼"}{" "}
                      {Math.abs(narrative.scoreChange).toFixed(1)}
                    </span>
                  )}
                  <span className={`font-mono ${narrative.healthScore != null ? scoreTone(narrative.healthScore) : "text-slate-500"}`}>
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
          { title: "Strongest Coins", rows: report.strongest, Icon: TrendingUp, tone: "text-green-500" },
          { title: "Weakest Coins", rows: report.weakest, Icon: TrendingDown, tone: "text-red-500" },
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
                    <span className={coin.scoreChange && coin.scoreChange < 0 ? "text-red-400" : "text-green-400"}>
                      {coin.scoreChange != null
                        ? `${coin.scoreChange > 0 ? "+" : ""}${coin.scoreChange.toFixed(1)}`
                        : "—"}
                    </span>
                  </span>
                </Link>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      <section>
        <h2 className="text-lg font-semibold text-white mb-3">Pick đã lưu ngày {report.date}</h2>
        <Card>
          <CardContent className="p-0">
            {report.picks.length === 0 ? (
              <p className="p-4 text-sm text-slate-500">Không có pick nào được lưu cho ngày này.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr className="border-b border-slate-800">
                      <th className="text-left font-medium px-4 py-2">Coin</th>
                      <th className="text-left font-medium px-4 py-2">Hướng</th>
                      <th className="text-left font-medium px-4 py-2">Vùng entry</th>
                      <th className="text-left font-medium px-4 py-2">TP1 / SL</th>
                      <th className="text-left font-medium px-4 py-2">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.picks.map((pick, index) => (
                      <tr key={`${pick.symbol}-${index}`} className="border-b border-slate-800/60">
                        <td className="px-4 py-2 text-white">
                          {pick.symbol}
                          {pick.pickKind !== "GENUINE" && (
                            <span className="ml-2 text-[10px] text-slate-500">fill</span>
                          )}
                        </td>
                        <td className={`px-4 py-2 ${pick.direction === "BULLISH" ? "text-green-400" : "text-red-400"}`}>
                          {pick.direction === "BULLISH" ? "LONG" : "SHORT"}
                        </td>
                        <td className="px-4 py-2 font-mono text-slate-300">
                          {pick.hasSetup && pick.entryLow != null && pick.entryHigh != null
                            ? `${pick.entryLow} – ${pick.entryHigh}`
                            : "—"}
                        </td>
                        <td className="px-4 py-2 font-mono text-slate-300">
                          {pick.tp1 != null ? pick.tp1 : "—"} / {pick.stopLoss != null ? pick.stopLoss : "—"}
                        </td>
                        <td className="px-4 py-2 text-slate-400">{pick.backtestStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
