"use client";

import { useQuery } from "@tanstack/react-query";
import { Activity, AlertCircle, CalendarClock, History } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";

type OpsStatus = {
  running: { jobName: string; startedAt: string } | null;
  lastCompleted: { jobName: string; completedAt: string | null; recordsProcessed: number | null } | null;
  lastFailed: { jobName: string; startedAt: string; errorMessage: string | null } | null;
  freshness: { pricesDate: string | null; catalystFetchedAt: string | null; eventsCreatedAt: string | null };
  counts: { inactiveCoins: number; inactiveEvents: number };
  upcomingEvents: number;
  recentAudit: { id: number; action: string; entityType: string; actor: string; createdAt: string }[];
  thresholds: { priceHours: number; catalystHours: number; eventHours: number };
};

async function readOpsStatus(): Promise<OpsStatus> {
  const res = await fetch("/api/admin/ops-status");
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "request failed");
  return json.data;
}

function timeAgo(value: string | null | undefined): string {
  if (!value) return "chưa có";
  const ms = Date.now() - new Date(value).getTime();
  if (Number.isNaN(ms)) return String(value);
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} giờ trước`;
  return `${Math.round(hours / 24)} ngày trước`;
}

/** Dữ liệu cũ hơn 2 ngày coi như có vấn đề vận hành. */
function stalenessTone(value: string | null | undefined, hours: number): "success" | "warning" {
  if (!value) return "warning";
  const ageMs = Date.now() - new Date(value).getTime();
  return ageMs > hours * 60 * 60 * 1000 ? "warning" : "success";
}

export function SystemStatusSection() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "ops-status"],
    queryFn: readOpsStatus,
    refetchInterval: 60_000,
  });

  if (isLoading || !data) {
    return (
      <Card>
        <CardContent>
          <div className="py-6 text-center">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
          </div>
        </CardContent>
      </Card>
    );
  }

  const runningLabel = data.running
    ? `${data.running.jobName} · đang chạy`
    : data.lastCompleted
      ? `${data.lastCompleted.jobName} · ${timeAgo(data.lastCompleted.completedAt)}`
      : "chưa có lượt chạy";

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Activity className="h-4 w-4 text-cyan-400" /> Scheduler
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 text-sm">
            <p className="text-white break-words">{runningLabel}</p>
            {data.running ? (
              <Badge variant="success">Đang chạy</Badge>
            ) : data.lastFailed ? (
              <div className="space-y-1">
                <Badge variant="danger">Lỗi gần nhất</Badge>
                <p className="text-xs text-red-300 break-words">
                  {data.lastFailed.jobName} · {timeAgo(data.lastFailed.startedAt)}
                  {data.lastFailed.errorMessage ? ` — ${data.lastFailed.errorMessage.slice(0, 120)}` : ""}
                </p>
              </div>
            ) : (
              <Badge variant="success">Không có lỗi gần đây</Badge>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <CalendarClock className="h-4 w-4 text-cyan-400" /> Độ tươi dữ liệu
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1.5 text-xs">
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Giá (ngày mới nhất)</span>
              <Badge variant={stalenessTone(data.freshness.pricesDate, data.thresholds.priceHours)}>
                {data.freshness.pricesDate ?? "chưa có"}
              </Badge>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Catalyst fetched</span>
              <Badge variant={stalenessTone(data.freshness.catalystFetchedAt, data.thresholds.catalystHours)}>
                {timeAgo(data.freshness.catalystFetchedAt)}
              </Badge>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Event mới nhất</span>
              <Badge variant={stalenessTone(data.freshness.eventsCreatedAt, data.thresholds.eventHours)}>
                {timeAgo(data.freshness.eventsCreatedAt)}
              </Badge>
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <AlertCircle className="h-4 w-4 text-cyan-400" /> Cần chú ý
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1.5 text-xs">
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Event hết hạn trong 7 ngày</span>
              <span className="text-white font-medium">{data.upcomingEvents}</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Coin đang tạm ẩn</span>
              <span className="text-white font-medium">{data.counts.inactiveCoins}</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Event đang tạm ẩn</span>
              <span className="text-white font-medium">{data.counts.inactiveEvents}</span>
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <History className="h-4 w-4 text-cyan-400" /> Thao tác admin gần đây
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.recentAudit.length === 0 ? (
            <p className="text-xs text-slate-500">Chưa có bản ghi.</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {data.recentAudit.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-2">
                  <span className="text-slate-300 truncate">
                    {row.action} · {row.entityType}
                  </span>
                  <span className="text-slate-500 flex-shrink-0">{row.actor}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
