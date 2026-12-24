"use client";

// R6 — bảng "chất lượng alert" cho admin: đọc GET /api/admin/radar/alert-stats
// (sent/failed/suppressed theo tier 7 ngày + precision alert Telegram đã gửi
// 30 ngày + coverage sent/linked + cap ngày/mức dùng + outbox gần đây kèm lý do
// SUPPRESSED/FAILED). Chỉ đọc, không có nút ghi.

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

interface OutboxUsageRow {
  targetKey: string;
  cappedSent: number;
  urgentSent: number;
  clusterSent: number;
}

interface ClusterSuppressionReason {
  reason: string;
  count: number;
}

interface ClusterAlertsByDay {
  day: string;
  count: number;
}

interface ClusterPriceFallback {
  outcomes: number;
  members: number;
  fallbackMembers: number;
  fallbackRatePct: number | null;
}

interface ClusterAutoTuneBlocked {
  at: number;
  blockedBy: string;
  current: number;
  next: number;
  candidateCount: number;
}

interface RecentOutboxRow {
  id: number;
  alertKey: string;
  channel: string;
  targetKey: string;
  tier: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string | null;
  sentAt: string | null;
}

interface AlertStatsPayload {
  windowDays: number;
  byTier: TierStat[];
  deliverySamples: number;
  deliveryP95Seconds: number | null;
  dailyCap?: number;
  clusterDailyCap?: number;
  clusterHighDailyCap?: number;
  clusterLowDailyCap?: number;
  usage?: OutboxUsageRow[];
  recent?: RecentOutboxRow[];
  clusterSuppressionReasons?: ClusterSuppressionReason[];
  clusterAlertsByDay?: ClusterAlertsByDay[];
  clusterPriceFallback?: ClusterPriceFallback | null;
  clusterAutoTuneBlocked?: ClusterAutoTuneBlocked | null;
  precision: {
    windowDays: number;
    cells: PrecisionCell[];
    coverage: CoverageRow[];
    clusterCells?: PrecisionCell[];
    clusterCoverage?: CoverageRow[];
  } | null;
}

const AUTO_TUNE_BLOCKED_REASON: Record<string, string> = {
  interval: "chờ đủ 2 giờ giữa hai lần ghi",
  "daily-cap": "đã đủ 4 lượt ghi/ngày",
  "claim-rejected": "instance khác vừa giành suất ghi",
};

function fmtTimeUtc7(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "—";
  return `${date.toLocaleString("vi-VN", {
    hour12: false,
    timeZone: "Asia/Ho_Chi_Minh",
  })} UTC+7`;
}

function statusClass(status: string): string {
  if (status === "SENT") return "text-emerald-300";
  if (status === "FAILED") return "text-rose-300";
  if (status === "SUPPRESSED") return "text-amber-300";
  return "text-slate-300";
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
            <p className="mt-1 text-[11px] text-slate-400">
              Cap ngày:{" "}
              <span className="font-semibold tabular-nums text-slate-200">
                {data.dailyCap === undefined
                  ? "—"
                  : data.dailyCap === 0
                    ? "không giới hạn"
                    : `${data.dailyCap} tin/kênh`}
              </span>{" "}
              {Array.isArray(data.usage) && data.usage.length > 0
                ? `· hôm nay: ${data.usage
                    .map(
                      (u) =>
                        `${u.targetKey} ${u.cappedSent}${
                          data.dailyCap && data.dailyCap > 0 ? `/${data.dailyCap}` : ""
                        }`
                    )
                    .join(" · ")}${
                    data.usage.some((u) => u.urgentSent > 0)
                      ? " (URGENT tính riêng, không vào cap)"
                      : ""
                  }`
                : "· hôm nay chưa gửi tin nào"}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Cap cụm:{" "}
              <span className="font-semibold tabular-nums text-slate-200">
                {data.clusterDailyCap === undefined
                  ? "—"
                  : data.clusterDailyCap === 0
                    ? "không giới hạn"
                    : `${data.clusterDailyCap} tin/kênh`}
              </span>{" "}
              (quan trọng {data.clusterHighDailyCap ?? "—"} · cập nhật {data.clusterLowDailyCap ?? "—"}){" "}
              {Array.isArray(data.usage) && data.usage.length > 0
                ? `· hôm nay: ${data.usage
                    .map((u) => `${u.targetKey} ${u.clusterSent}`)
                    .join(" · ")}`
                : "· hôm nay chưa gửi tin cụm nào"}
            </p>
            {(Array.isArray(data.byTier) ? data.byTier : []).length === 0 ? (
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
                    {(Array.isArray(data.byTier) ? data.byTier : []).map((row) => (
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
              Outbox gần đây · trạng thái và lý do
            </h4>
            {!Array.isArray(data.recent) || data.recent.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">Chưa có dòng outbox nào.</p>
            ) : (
              <div className="mt-1 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-3 font-medium">Tạo</th>
                      <th className="py-1.5 pr-3 font-medium">Tier</th>
                      <th className="py-1.5 pr-3 font-medium">Trạng thái</th>
                      <th className="py-1.5 pr-3 font-medium">Kênh / đích</th>
                      <th className="py-1.5 font-medium">Lý do</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.recent.map((row) => (
                      <tr key={row.id} className="text-slate-300">
                        <td className="py-1.5 pr-3 whitespace-nowrap tabular-nums">
                          {fmtTimeUtc7(row.createdAt)}
                        </td>
                        <td className="py-1.5 pr-3">{row.tier ?? "—"}</td>
                        <td className={`py-1.5 pr-3 font-medium ${statusClass(row.status)}`}>
                          {row.status}
                          {row.attempts > 0 ? ` (${row.attempts})` : ""}
                        </td>
                        <td className="py-1.5 pr-3">
                          {row.channel} · {row.targetKey}
                        </td>
                        <td className="py-1.5 text-[11px] text-slate-400">
                          {row.lastError ?? "—"}
                        </td>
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
            ) : !Array.isArray(data.precision.cells) || data.precision.cells.length === 0 ? (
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

          <div>
            <h4 className="text-xs font-semibold text-slate-200">
              Precision alert cụm · outcome thật (return trung bình member)
            </h4>
            {!data.precision ||
            !Array.isArray(data.precision.clusterCells) ||
            data.precision.clusterCells.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">
                Chưa có tin cụm SENT nào có outcome đủ member để đo.
                {data.precision?.clusterCoverage?.length
                  ? ` Coverage: ${data.precision.clusterCoverage
                      .map((row) => `${row.linked}/${row.sent}`)
                      .join(" · ")}`
                  : ""}
              </p>
            ) : (
              <>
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
                      {data.precision.clusterCells.map((cell) => (
                        <tr key={`cluster|${cell.tier}|${cell.horizon}`} className="text-slate-300">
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
                {data.precision.clusterCoverage && data.precision.clusterCoverage.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {data.precision.clusterCoverage.map((row) => (
                      <span
                        key={`cluster-coverage-${row.tier}`}
                        className="rounded-full border border-slate-700 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300"
                      >
                        Cụm: {row.linked}/{row.sent}
                      </span>
                    ))}
                  </div>
                ) : null}
                {data.clusterPriceFallback && data.clusterPriceFallback.outcomes > 0 ? (
                  <p className="mt-2 text-[11px] text-slate-400">
                    Giá vào từ snapshot:{" "}
                    <span className="font-semibold tabular-nums text-slate-200">
                      {data.clusterPriceFallback.fallbackRatePct === null
                        ? "—"
                        : `${(100 - data.clusterPriceFallback.fallbackRatePct).toFixed(1)}%`}
                    </span>{" "}
                    · fallback giá đóng cửa {data.clusterPriceFallback.fallbackMembers}/
                    {data.clusterPriceFallback.members} member ·{" "}
                    {data.clusterPriceFallback.outcomes} outcome
                  </p>
                ) : null}
              </>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold text-slate-200">
              Tự điều chỉnh ngưỡng cụm (auto-tune)
            </h4>
            {data.clusterAutoTuneBlocked ? (
              <p className="mt-1 text-[11px] text-amber-200/90">
                Đề xuất {data.clusterAutoTuneBlocked.current} → {data.clusterAutoTuneBlocked.next}%
                {" "}({data.clusterAutoTuneBlocked.candidateCount} cụm) bị chặn lúc{" "}
                {fmtTimeUtc7(new Date(data.clusterAutoTuneBlocked.at).toISOString())} ·{" "}
                {AUTO_TUNE_BLOCKED_REASON[data.clusterAutoTuneBlocked.blockedBy] ??
                  data.clusterAutoTuneBlocked.blockedBy}
              </p>
            ) : (
              <p className="mt-1 text-[11px] text-slate-500">
                Chưa có đề xuất nào bị chặn. Giới hạn: tối đa 1 lần ghi/2 giờ và 4 lần/ngày.
              </p>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold text-slate-200">Lý do chặn cụm (7 ngày)</h4>
            {!Array.isArray(data.clusterSuppressionReasons) ||
            data.clusterSuppressionReasons.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">Chưa có tin cụm nào bị chặn.</p>
            ) : (
              <div className="mt-1 flex flex-wrap gap-2">
                {data.clusterSuppressionReasons.map((row) => (
                  <span
                    key={row.reason}
                    className="rounded-full border border-slate-700 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300"
                  >
                    {row.reason}: {row.count}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold text-slate-200">Tin cụm theo ngày (7 ngày)</h4>
            {!Array.isArray(data.clusterAlertsByDay) || data.clusterAlertsByDay.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">Chưa có tin cụm nào được gửi.</p>
            ) : (
              <div className="mt-1 flex flex-wrap gap-2">
                {data.clusterAlertsByDay.map((row) => (
                  <span
                    key={row.day}
                    className="rounded-full border border-slate-700 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300"
                  >
                    {row.day}: {row.count}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
