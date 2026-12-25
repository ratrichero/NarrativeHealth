"use client";

// NH-03A — card admin hiển thị chất lượng dữ liệu prediction. Chỉ đọc số liệu
// đã gộp từ `/api/admin/radar/prediction-quality`. Không dùng Wilson CI, không
// tạo quyết định, không hiển thị accuracy.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Database, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PredictionQualityPayload } from "@/lib/market/prediction-quality";

const DAY_OPTIONS = [7, 30, 90];

function formatNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("vi-VN");
}

function formatRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function formatSeconds(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 60) return `${value.toFixed(1)}s`;
  if (abs < 3600) return `${(value / 60).toFixed(1)} phút`;
  if (abs < 86_400) return `${(value / 3600).toFixed(1)} giờ`;
  return `${(value / 86_400).toFixed(1)} ngày`;
}

export function RadarPredictionQualityCard() {
  const [days, setDays] = useState(30);
  const { data, isLoading, error, isFetching, refetch } = useQuery<PredictionQualityPayload>({
    queryKey: ["admin", "radar-prediction-quality", days],
    queryFn: async () => {
      const res = await fetch(`/api/admin/radar/prediction-quality?days=${days}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "Không đọc được prediction quality.");
      return json.data as PredictionQualityPayload;
    },
    refetchInterval: 120_000,
  });

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Database className="h-4 w-4 text-cyan-400" /> Chất lượng dữ liệu prediction (NH-03A)
          </h4>
          <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-500">
            Snapshot, coverage outcome theo horizon, độ trễ và phân phối gap trên{" "}
            <code>radar_bias_log</code> + <code>radar_bias_outcome</code>. Chỉ đo chất lượng dữ
            liệu, không phải accuracy hay lợi nhuận giao dịch.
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
          <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> Đang tính chất lượng dữ
          liệu…
        </p>
      ) : error || !data ? (
        <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          {error instanceof Error ? error.message : "Không đọc được prediction quality."}
        </p>
      ) : (
        <>
          {data.capped ? (
            <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              {data.warning ??
                "Kết quả sử dụng tối đa 500.000 snapshot mới nhất; dữ liệu cũ hơn có thể không được tính."}
            </p>
          ) : null}

          <p className="mt-3 text-[11px] text-slate-400">
            {formatNumber(data.window.rowsTotal)} row trong {data.window.days} ngày · phân tích{" "}
            <span className="tabular-nums text-slate-200">
              {formatNumber(data.window.rowsScanned)}
            </span>{" "}
            row · {data.capped ? "tập bị giới hạn" : "toàn bộ cửa sổ"} · từ{" "}
            {new Date(data.window.since).toLocaleDateString("vi-VN")} đến{" "}
            {new Date(data.window.until).toLocaleDateString("vi-VN")}
          </p>
          {data.capped ? (
            <p className="mt-1 text-[10px] text-amber-300/80">
              Coverage, gap và episode bên dưới chỉ tính trên tập dữ liệu bị giới hạn.
            </p>
          ) : null}

          <div className="mt-4">
            <p className="text-[11px] font-medium text-slate-300">Coverage outcome theo horizon</p>
            <div className="mt-1.5 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Horizon</th>
                    <th className="py-2 pr-3 text-right font-medium">Tổng</th>
                    <th className="py-2 pr-3 text-right font-medium">Immature</th>
                    <th className="py-2 pr-3 text-right font-medium">Pending</th>
                    <th className="py-2 pr-3 text-right font-medium">Đã trưởng thành</th>
                    <th className="py-2 pr-3 text-right font-medium">Có outcome</th>
                    <th className="py-2 pr-3 text-right font-medium">Unverified</th>
                    <th className="py-2 pr-3 text-right font-medium">Close null</th>
                    <th className="py-2 pr-3 text-right font-medium">Coverage</th>
                    <th className="py-2 text-right font-medium">Null rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.coverage.horizons.map((row) => (
                    <tr key={row.horizon} className="text-slate-300">
                      <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(row.total)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.immature)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.pending)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.matured)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.withOutcome)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.recordedUnverified)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatNumber(row.incomplete)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatRate(row.coverageRate)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {formatRate(row.closePctNullRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500">
              Coverage = có outcome / đã trưởng thành. Row có outcome được phân loại trước tuổi
              horizon. Neutral được tính vào coverage. ERROR không suy ra được từ DB hiện có.
              RECORDED_UNVERIFIED chưa xác minh đủ nến.
            </p>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <p className="text-[11px] font-medium text-slate-300">Độ trễ logged_at → computed_at</p>
              <div className="mt-1.5 overflow-x-auto">
                <table className="w-full min-w-[420px] text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Horizon</th>
                      <th className="py-2 pr-3 text-right font-medium">N</th>
                      <th className="py-2 pr-3 text-right font-medium">Trung vị</th>
                      <th className="py-2 pr-3 text-right font-medium">P95</th>
                      <th className="py-2 text-right font-medium">Âm</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.latency.horizons.map((row) => (
                      <tr key={row.horizon} className="text-slate-300">
                        <td className="py-2 pr-3 font-medium text-slate-200">{row.horizon}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(row.n)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {formatSeconds(row.medianSeconds)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {formatSeconds(row.p95Seconds)}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {formatNumber(row.negativeCount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium text-slate-300">Phân phối gap cùng stream</p>
              <div className="mt-1.5 overflow-x-auto">
                <table className="w-full min-w-[320px] text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Khoảng gap</th>
                      <th className="py-2 text-right font-medium">Số cặp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.gaps.buckets.map((bucket) => (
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
              <p className="mt-1 text-[10px] text-slate-500">
                {formatNumber(data.gaps.n)} cặp · trung vị {formatSeconds(data.gaps.medianSeconds)} ·
                P95 {formatSeconds(data.gaps.p95Seconds)} · row biên:{" "}
                {formatNumber(data.gaps.boundaryRowsUsed)}
              </p>
            </div>
          </div>

          <div className="mt-4">
            <p className="text-[11px] font-medium text-slate-300">
              Độ nhạy episode theo G giả định (không phải G chính thức)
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
                    <th className="py-2 text-right font-medium">TB snapshot/episode</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.episodeSensitivity.rows.map((row) => (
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
                        {row.avgSnapshotsPerEpisode === null
                          ? "—"
                          : row.avgSnapshotsPerEpisode.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500">
              “Tiếp nối từ biên” là episode được quan sát tiếp tục từ row gần nhất trước cửa sổ;
              không biết thời điểm bắt đầu thật. Snapshot/episode không độc lập thống kê. Không
              tính accuracy theo episode.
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
