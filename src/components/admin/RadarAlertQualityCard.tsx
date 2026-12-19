"use client";

// R6 — bảng "chất lượng alert" cho admin: đọc GET /api/admin/radar/alert-stats
// (sent/failed/suppressed theo tier 7 ngày + precision alert Telegram đã gửi
// 30 ngày + coverage sent/linked). Chỉ đọc, không có nút ghi.

import { useQuery } from "@tanstack/react-query";
import { Gauge, Loader2 } from "lucide-react";

interface TierStat {
  tier: string;
  sent: number;
  failed: number;
  suppressed: number;
  pending: number;
}

interface PrecisionCell {
  tier: string;
  horizon: string;
  n: number;
  wins: number;
  hitRate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  reliable: boolean;
  belowCoinFlip: boolean;
}

interface CoverageRow {
  tier: string;
  sent: number;
  linked: number;
}

interface AlertStatsPayload {
  windowDays: number;
  byTier: TierStat[];
  deliverySamples: number;
  deliveryP95Seconds: number | null;
  precision: {
    windowDays: number;
    cells: PrecisionCell[];
    coverage: CoverageRow[];
  } | null;
}

function fmtPct(value: number | null): string {
  return value === null || value === undefined ? "—" : `${value}%`;
}

function fmtCi(cell: PrecisionCell): string {
  if (cell.ciLow === null || cell.ciHigh === null) return "—";
  return `${cell.ciLow}–${cell.ciHigh}%`;
}

export function RadarAlertQualityCard() {
  const { data, isLoading, error } = useQuery<AlertStatsPayload>({
    queryKey: ["admin", "radar-alert-stats"],
    queryFn: async () => {
      const res = await fetch("/api/admin/radar/alert-stats", { cache: "no-store" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "Không đọc được chất lượng alert.");
      return json.data as AlertStatsPayload;
    },
    refetchInterval: 60_000,
  });

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
        <Gauge className="h-4 w-4 text-cyan-400" /> Chất lượng alert
      </h3>
      <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-500">
        Outbox 7 ngày theo tier (sent/failed/suppressed) và precision alert Telegram đã gửi 30
        ngày (dedupe theo tín hiệu, Wilson CI). Tier có mẫu ≥20 và CI trên &lt; 50% bị khoá
        Telegram tự động.
      </p>

      {isLoading ? (
        <p className="mt-3 text-xs text-slate-400">
          <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> Đang đọc số liệu…
        </p>
      ) : error || !data ? (
        <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          {error instanceof Error ? error.message : "Không đọc được chất lượng alert."}
        </p>
      ) : (
        <div className="mt-3 space-y-4">
          <div>
            <h4 className="text-xs font-semibold text-slate-200">
              Outbox {data.windowDays} ngày · p95 gửi{" "}
              {data.deliveryP95Seconds === null ? "—" : `${data.deliveryP95Seconds}s`}
            </h4>
            {data.byTier.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">Chưa có alert nào trong cửa sổ.</p>
            ) : (
              <div className="mt-1 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-3 font-medium">Tier</th>
                      <th className="py-1.5 pr-3 text-right font-medium">Sent</th>
                      <th className="py-1.5 pr-3 text-right font-medium">Failed</th>
                      <th className="py-1.5 pr-3 text-right font-medium">Suppressed</th>
                      <th className="py-1.5 text-right font-medium">Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.byTier.map((row) => (
                      <tr key={row.tier} className="text-slate-300">
                        <td className="py-1.5 pr-3 font-medium text-slate-200">{row.tier}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{row.sent}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{row.failed}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{row.suppressed}</td>
                        <td className="py-1.5 text-right tabular-nums">{row.pending}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold text-slate-200">
              Precision Telegram đã gửi · {data.precision?.windowDays ?? 30} ngày
            </h4>
            {!data.precision ? (
              <p className="mt-1 text-xs text-slate-500">Chưa đọc được precision.</p>
            ) : data.precision.cells.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">
                Chưa có alert nào đã gửi và có outcome để đo.
              </p>
            ) : (
              <div className="mt-1 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-3 font-medium">Tier / horizon</th>
                      <th className="py-1.5 pr-3 text-right font-medium">Win</th>
                      <th className="py-1.5 pr-3 text-right font-medium">Hit rate</th>
                      <th className="py-1.5 pr-3 text-right font-medium">CI 95%</th>
                      <th className="py-1.5 font-medium">Cờ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.precision.cells.map((cell) => (
                      <tr key={`${cell.tier}|${cell.horizon}`} className="text-slate-300">
                        <td className="py-1.5 pr-3 font-medium text-slate-200">
                          {cell.tier}/{cell.horizon}
                        </td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">
                          {cell.wins}/{cell.n}
                        </td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">
                          {fmtPct(cell.hitRate)}
                        </td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{fmtCi(cell)}</td>
                        <td className="py-1.5 text-[11px]">
                          {cell.belowCoinFlip ? (
                            <span className="text-rose-300">dưới 50%</span>
                          ) : cell.reliable ? (
                            <span className="text-emerald-300">đủ mẫu</span>
                          ) : (
                            <span className="text-slate-500">mẫu mỏng</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {data.precision && data.precision.coverage.length > 0 ? (
            <div>
              <h4 className="text-xs font-semibold text-slate-200">
                Coverage · alert gửi / nối được outcome
              </h4>
              <div className="mt-1 flex flex-wrap gap-2">
                {data.precision.coverage.map((row) => (
                  <span
                    key={row.tier}
                    className="rounded-full border border-slate-700 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300"
                  >
                    {row.tier}: {row.linked}/{row.sent}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
