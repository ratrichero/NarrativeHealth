"use client";

// NH-03B — card admin hiển thị accuracy & consistency mô tả. Chỉ đọc số liệu
// đã gộp từ `/api/admin/radar/accuracy-consistency`. Không dùng Wilson CI,
// không tính episode accuracy, không hiển thị BUY/SELL, không nút hành động.
// Entry-aware là tham chiếu tới track record hiện có (reference-only).

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Gauge, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  AccuracyConsistencyPayload,
  DirectionalGroupRow,
} from "@/lib/market/accuracy-consistency";

const DAY_OPTIONS = [7, 30, 90];

function formatNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("vi-VN");
}

function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

function formatRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toFixed(2);
}

function formatSeconds(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 60) return `${value.toFixed(1)}s`;
  if (abs < 3600) return `${(value / 60).toFixed(1)} phút`;
  if (abs < 86_400) return `${(value / 3600).toFixed(1)} giờ`;
  return `${(value / 86_400).toFixed(1)} ngày`;
}

function formatAvg(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

function DirectionalTable({
  title,
  rows,
}: {
  title: string;
  rows: DirectionalGroupRow[];
}) {
  return (
    <div>
      <p className="text-[11px] font-medium text-slate-300">{title}</p>
      <div className="mt-1.5 overflow-x-auto">
        <table className="w-full min-w-[620px] text-left text-xs">
          <thead className="text-[10px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="py-2 pr-3 font-medium">Horizon</th>
              <th className="py-2 pr-3 font-medium">Nhóm</th>
              <th className="py-2 pr-3 text-right font-medium">N có close</th>
              <th className="py-2 pr-3 text-right font-medium">N directional</th>
              <th className="py-2 pr-3 text-right font-medium">Wins</th>
              <th className="py-2 pr-3 text-right font-medium">Win rate</th>
              <th className="py-2 text-right font-medium">Avg return</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-2 text-slate-500">
                  Không có dữ liệu trong cửa sổ.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={`${row.horizon}|${row.key}`} className="text-slate-300">
                  <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                  <td className="py-2 pr-3">{row.key}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {formatNumber(row.nWithClose)}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {formatNumber(row.nDirectional)}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(row.wins)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {formatPct(row.winRatePct)}
                  </td>
                  <td className="py-2 text-right tabular-nums">{formatAvg(row.avgReturnPct)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RadarAccuracyConsistencyCard() {
  const [days, setDays] = useState(30);
  const { data, isLoading, error, isFetching, refetch } = useQuery<AccuracyConsistencyPayload>({
    queryKey: ["admin", "radar-accuracy-consistency", days],
    queryFn: async () => {
      const res = await fetch(`/api/admin/radar/accuracy-consistency?days=${days}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "Không đọc được accuracy consistency.");
      return json.data as AccuracyConsistencyPayload;
    },
    refetchInterval: 120_000,
  });

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Gauge className="h-4 w-4 text-cyan-400" /> Độ tin cậy prediction (NH-03B)
          </h4>
          <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-500">
            Directional win rate theo horizon/bias/side/regime/engine, độ trễ outcome tách theo
            trạng thái, overdue pending và cấu trúc episode. Chỉ mô tả, không phải accuracy độc
            lập hay lợi nhuận giao dịch.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-slate-700 p-0.5">
            {DAY_OPTIONS.map((option) => (
              <button
                key={option}
                onClick={() => setDays(option)}
                className={cn(
                  "rounded-md px-2 py-1 text-[11px] transition",
                  days === option
                    ? "bg-cyan-500/15 text-cyan-300"
                    : "text-slate-400 hover:bg-slate-800"
                )}
              >
                {option} ngày
              </button>
            ))}
          </div>
          <button
            onClick={() => void refetch()}
            disabled={isFetching}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-60"
          >
            {isFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Làm mới
          </button>
        </div>
      </div>

      {isLoading ? (
        <p className="mt-3 text-xs text-slate-400">
          <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> Đang tính độ tin cậy
          prediction…
        </p>
      ) : error || !data ? (
        <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          {error instanceof Error ? error.message : "Không đọc được accuracy consistency."}
        </p>
      ) : (
        <>
          {data.capped ? (
            <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              {data.warning}
            </p>
          ) : null}

          <p className="mt-3 text-[11px] text-slate-400">
            {formatNumber(data.window.rowsTotal)} row trong {data.window.days} ngày · phân tích{" "}
            <span className="tabular-nums text-slate-200">
              {formatNumber(data.window.rowsScanned)}
            </span>{" "}
            row · boundary{" "}
            <span className="tabular-nums text-slate-200">
              {formatNumber(data.window.boundaryRows)}
            </span>{" "}
            row · {data.capped ? "tập bị giới hạn" : "toàn bộ cửa sổ"} · từ{" "}
            {new Date(data.window.since).toLocaleDateString("vi-VN")} đến{" "}
            {new Date(data.window.until).toLocaleDateString("vi-VN")}
          </p>
          <p className="mt-1 text-[10px] text-slate-500">
            Boundary chỉ dùng cho continuity và không tính vào snapshot. Mọi metric dùng chung
            một selected set.
          </p>

          <div className="mt-4 space-y-4">
            <DirectionalTable title="Directional theo horizon × bias" rows={data.directional.byHorizonBias} />
            <div className="grid gap-4 lg:grid-cols-3">
              <DirectionalTable title="Theo side (universe)" rows={data.directional.byHorizonSide} />
              <DirectionalTable title="Theo regime" rows={data.directional.byHorizonRegime} />
              <DirectionalTable title="Theo engine_version" rows={data.directional.byHorizonEngine} />
            </div>
            <p className="text-[10px] leading-relaxed text-slate-500">
              {data.definitions.directionalRule} {data.definitions.populationRule}
            </p>
          </div>

          <div className="mt-5">
            <p className="text-[11px] font-medium text-slate-300">
              Độ trễ outcome tách theo trạng thái
            </p>
            <div className="mt-1.5 overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Horizon</th>
                    <th className="py-2 pr-3 text-right font-medium">N unverified</th>
                    <th className="py-2 pr-3 text-right font-medium">Trung vị</th>
                    <th className="py-2 pr-3 text-right font-medium">P95</th>
                    <th className="py-2 pr-3 text-right font-medium">Excess trung vị</th>
                    <th className="py-2 pr-3 text-right font-medium">Late &gt;1h</th>
                    <th className="py-2 pr-3 text-right font-medium">Late &gt;6h</th>
                    <th className="py-2 text-right font-medium">Late &gt;24h</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.latency.recordedUnverified.map((row) => (
                    <tr key={row.horizon} className="text-slate-300">
                      <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(row.n)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatSeconds(row.medianSeconds)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatSeconds(row.p95Seconds)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatSeconds(row.excessMedianSeconds)}
                      </td>
                      {row.lateCounts.map((late) => (
                        <td key={late.thresholdHours} className="py-2 pr-3 text-right tabular-nums">
                          {formatNumber(late.count)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-[10px] text-slate-500">
              Late 1h/6h/24h là sensitivity buckets cho phần excess delay, không phải ngưỡng vận
              hành. {data.definitions.candleAlignmentNote}
            </p>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div>
                <p className="text-[11px] font-medium text-slate-300">
                  INCOMPLETE — thời gian ghi nhận incomplete
                </p>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full min-w-[360px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Horizon</th>
                        <th className="py-2 pr-3 text-right font-medium">N</th>
                        <th className="py-2 pr-3 text-right font-medium">Trung vị</th>
                        <th className="py-2 text-right font-medium">P95</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.latency.incomplete.map((row) => (
                        <tr key={row.horizon} className="text-slate-300">
                          <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatNumber(row.n)}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatSeconds(row.medianSeconds)}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {formatSeconds(row.p95Seconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  Không gọi là successful outcome latency.
                </p>
              </div>

              <div>
                <p className="text-[11px] font-medium text-slate-300">
                  PENDING đã trưởng thành — overdue
                </p>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full min-w-[360px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Horizon</th>
                        <th className="py-2 pr-3 text-right font-medium">N</th>
                        <th className="py-2 pr-3 text-right font-medium">Trung vị</th>
                        <th className="py-2 text-right font-medium">P95</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.latency.overduePending.map((row) => (
                        <tr key={row.horizon} className="text-slate-300">
                          <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatNumber(row.n)}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatSeconds(row.medianOverdueSeconds)}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {formatSeconds(row.p95OverdueSeconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">{data.definitions.overdueRule}</p>
              </div>
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div>
                <p className="text-[11px] font-medium text-slate-300">
                  Top symbol có excess delay cao
                </p>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full min-w-[360px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Symbol</th>
                        <th className="py-2 pr-3 font-medium">Horizon</th>
                        <th className="py-2 pr-3 text-right font-medium">N</th>
                        <th className="py-2 text-right font-medium">Excess trung vị</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.latency.topLateSymbols.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-2 text-slate-500">
                            Không có dữ liệu.
                          </td>
                        </tr>
                      ) : (
                        data.latency.topLateSymbols.map((row) => (
                          <tr key={`${row.symbol}|${row.horizon}`} className="text-slate-300">
                            <td className="py-2 pr-3 font-medium text-slate-200">{row.symbol}</td>
                            <td className="py-2 pr-3">{row.horizon}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {formatNumber(row.n)}
                            </td>
                            <td className="py-2 text-right tabular-nums">
                              {formatSeconds(row.medianExcessSeconds)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <p className="text-[11px] font-medium text-slate-300">
                  Hoạt động ghi nhận outcome theo ngày
                </p>
                <div className="mt-1.5 max-h-48 overflow-auto">
                  <table className="w-full min-w-[360px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Ngày</th>
                        <th className="py-2 pr-3 text-right font-medium">Outcome</th>
                        <th className="py-2 text-right font-medium">First / Last</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.latency.recordingActivityByDay.length === 0 ? (
                        <tr>
                          <td colSpan={3} className="py-2 text-slate-500">
                            Không có dữ liệu.
                          </td>
                        </tr>
                      ) : (
                        data.latency.recordingActivityByDay.map((row) => (
                          <tr key={row.day} className="text-slate-300">
                            <td className="py-2 pr-3 font-medium text-slate-200">{row.day}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {formatNumber(row.outcomesRecorded)}
                            </td>
                            <td className="py-2 text-right text-[10px] tabular-nums text-slate-400">
                              {row.firstComputed
                                ? new Date(row.firstComputed).toLocaleTimeString("vi-VN")
                                : "—"}{" "}
                              /{" "}
                              {row.lastComputed
                                ? new Date(row.lastComputed).toLocaleTimeString("vi-VN")
                                : "—"}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  Thống kê hoạt động ghi nhận outcome, không suy ra scheduler downtime.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-5">
            <p className="text-[11px] font-medium text-slate-300">
              Pseudo-replication & episode (chỉ cấu trúc, không accuracy)
            </p>
            <div className="mt-1.5 overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">G (giờ)</th>
                    <th className="py-2 pr-3 text-right font-medium">Snapshot</th>
                    <th className="py-2 pr-3 text-right font-medium">Episode chạm cửa sổ</th>
                    <th className="py-2 pr-3 text-right font-medium">Bắt đầu trong cửa sổ</th>
                    <th className="py-2 pr-3 text-right font-medium">Tiếp nối từ biên</th>
                    <th className="py-2 text-right font-medium">Tỷ lệ episode/snapshot</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.pseudoReplication.episodesByG.map((row) => (
                    <tr key={row.gapHours} className="text-slate-300">
                      <td className="py-2 pr-3 font-medium text-slate-200">{row.gapHours}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.snapshotsInWindow)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.episodesTouchingWindow)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.episodesStartedInWindow)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.episodesStartedBeforeWindow)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {formatRate(row.episodeToSnapshotRatio)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500">
              {data.definitions.episodeRule} Tỷ lệ episode/snapshot chỉ mô tả mức gom nhóm, không
              phải effective sample size. {data.definitions.boundaryRule}
            </p>

            <div className="mt-3 grid gap-4 lg:grid-cols-2">
              <div>
                <p className="text-[11px] font-medium text-slate-300">Dominant stream</p>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full min-w-[300px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Symbol</th>
                        <th className="py-2 pr-3 font-medium">Side</th>
                        <th className="py-2 pr-3 text-right font-medium">N</th>
                        <th className="py-2 text-right font-medium">Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.pseudoReplication.dominantStreams.map((row) => (
                        <tr key={`${row.symbol}|${row.side}`} className="text-slate-300">
                          <td className="py-2 pr-3 font-medium text-slate-200">{row.symbol}</td>
                          <td className="py-2 pr-3">{row.side}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatNumber(row.n)}
                          </td>
                          <td className="py-2 text-right tabular-nums">{formatPct(row.sharePct)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-300">Phân phối gap cùng stream</p>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full min-w-[240px] text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Khoảng gap</th>
                        <th className="py-2 text-right font-medium">Số cặp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.pseudoReplication.gapDistribution.buckets.map((bucket) => (
                        <tr key={bucket.key} className="text-slate-300">
                          <td className="py-2 pr-3">{bucket.label}</td>
                          <td className="py-2 text-right tabular-nums">
                            {formatNumber(bucket.count)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
            <p className="text-[11px] font-medium text-slate-300">
              Directional vs entry-aware (reference-only)
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
              {data.directionalVsEntryAware.populationNote}
            </p>
            <a
              href={data.directionalVsEntryAware.entryAwareReference.path}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block text-[11px] text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200"
            >
              Tham chiếu track record: {data.directionalVsEntryAware.entryAwareReference.path}
            </a>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
              {data.directionalVsEntryAware.entryAwareReference.note}
            </p>
          </div>

          <ul className="mt-4 list-disc space-y-1 pl-4 text-[10px] leading-relaxed text-slate-500">
            {data.limitations.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
