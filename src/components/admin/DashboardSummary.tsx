"use client";

import { useQuery } from "@tanstack/react-query";
import { Activity, AlertCircle, BarChart3, Bell, Zap } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";

async function readJson(path: string) {
  const res = await fetch(path);
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "request failed");
  return json.data;
}

export function DashboardSummary() {
  const catalystSync = useQuery({
    queryKey: ["admin", "catalyst-sync", "status"],
    queryFn: () => readJson("/api/admin/catalyst/sync"),
    refetchInterval: 60_000,
  });
  const llmStatus = useQuery({
    queryKey: ["admin", "llm", "status"],
    queryFn: () => readJson("/api/admin/llm/status"),
    refetchInterval: 30_000,
  });
  const movers = useQuery({
    queryKey: ["admin", "square-movers", "status"],
    queryFn: () => readJson("/api/admin/square/movers"),
    refetchInterval: 60_000,
  });
  const coverage = useQuery({
    queryKey: ["admin", "catalyst-coverage"],
    queryFn: () => readJson("/api/admin/catalyst/coverage"),
    refetchInterval: 5 * 60_000,
  });
  const alertHistory = useQuery({
    queryKey: ["admin", "alerts", "history"],
    queryFn: () => readJson("/api/admin/alerts/history"),
    refetchInterval: 60_000,
  });

  const isLoading =
    catalystSync.isLoading ||
    llmStatus.isLoading ||
    movers.isLoading ||
    coverage.isLoading ||
    alertHistory.isLoading;

  const catalystInfo = catalystSync.data?.info;
  const failingSources = (catalystSync.data?.sources ?? []).filter((s: any) => s.failing);
  const staleSources = (catalystSync.data?.sources ?? []).filter((s: any) => s.stale);
  const unackedAlerts = (alertHistory.data ?? []).filter((a: any) => !a.acknowledged).length;
  const llmTiers = llmStatus.data?.tiers ?? [];
  const failingLlm = llmTiers.filter((t: any) => t.calls > 0 && t.ok === 0);
  const lastMovers = movers.data?.lastExecution;
  const coveragePct = coverage.data?.totals?.coveragePct;

  return (
    <Card>
      <CardHeader className="p-4 md:p-5">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-5 w-5 text-cyan-400" />
          <CardTitle className="text-base md:text-lg">Tổng quan hệ thống</CardTitle>
          <span className="text-xs text-slate-500">tự cập nhật mỗi 30–60s</span>
        </div>
      </CardHeader>
      <CardContent className="p-4 md:p-5 space-y-4">
        {isLoading ? (
          <div className="py-4 text-center">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3">
                <div className="flex items-center gap-2 mb-1">
                  <Zap className="h-4 w-4 text-violet-400" />
                  <span className="text-xs text-slate-400">Catalyst sync</span>
                </div>
                {catalystInfo?.state === "never_synced" ? (
                  <Badge variant="warning">Chưa đồng bộ</Badge>
                ) : failingSources.length > 0 ? (
                  <Badge variant="danger">{failingSources.length} nguồn lỗi</Badge>
                ) : staleSources.length > 0 ? (
                  <Badge variant="danger">{staleSources.length} nguồn STALE</Badge>
                ) : (
                  <Badge variant="success">OK</Badge>
                )}
              </div>

              <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3">
                <div className="flex items-center gap-2 mb-1">
                  <Activity className="h-4 w-4 text-cyan-400" />
                  <span className="text-xs text-slate-400">LLM health</span>
                </div>
                {failingLlm.length > 0 ? (
                  <Badge variant="danger">{failingLlm.length} tier fail</Badge>
                ) : llmTiers.length === 0 ? (
                  <Badge variant="neutral">Chưa có call</Badge>
                ) : (
                  <Badge variant="success">OK</Badge>
                )}
              </div>

              <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3">
                <div className="flex items-center gap-2 mb-1">
                  <BarChart3 className="h-4 w-4 text-cyan-400" />
                  <span className="text-xs text-slate-400">Top Movers</span>
                </div>
                {lastMovers ? (
                  <span className="text-xs text-slate-300">
                    {lastMovers.published} đăng · {lastMovers.failed} lỗi
                  </span>
                ) : (
                  <Badge variant="neutral">Chưa chạy</Badge>
                )}
              </div>

              <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3">
                <div className="flex items-center gap-2 mb-1">
                  <Bell className="h-4 w-4 text-amber-400" />
                  <span className="text-xs text-slate-400">Cảnh báo chưa ack</span>
                </div>
                {unackedAlerts > 0 ? (
                  <Badge variant="warning">{unackedAlerts}</Badge>
                ) : (
                  <Badge variant="success">0</Badge>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <span>
                Catalyst coverage:{" "}
                <span className="text-slate-200 font-medium">
                  {coveragePct === null || coveragePct === undefined ? "—" : `${coveragePct}%`}
                </span>{" "}
                outlier có catalyst
              </span>
              {coverage.data?.factsAvailable != null && (
                <span>
                  · {coverage.data.factsAvailable} fact còn hạn
                </span>
              )}
              {lastMovers?.completedAt && (
                <span>
                  · Lần movers cuối: {new Date(lastMovers.completedAt).toLocaleString("vi-VN")}
                </span>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
