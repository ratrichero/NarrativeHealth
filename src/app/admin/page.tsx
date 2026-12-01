"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ChatAnalyticsSection } from "@/components/admin/ChatAnalyticsSection";
import { ChatReportSection } from "@/components/admin/ChatReportSection";
import { LlmProvidersSection } from "@/components/admin/LlmProvidersSection";
import { DashboardSummary } from "@/components/admin/DashboardSummary";
import { AdminLoading, AdminError } from "@/components/admin/AdminState";
import { BulkActionBar } from "@/components/admin/BulkActionBar";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  Settings,
  Database,
  RefreshCw,
  Plus,
  Trash2,
  Check,
  AlertCircle,
  Play,
  Edit2,
  X,
  Search,
  GitBranch,
  Gavel,
  ToggleLeft,
  ToggleRight,
  MessageSquare,
  LockKeyhole,
  ShieldCheck,
  Layers,
  Coins,
  Bell,
  BarChart3,
  ScrollText,
  LogOut,
  Users,
  Activity,
  TrendingUp,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import type { AdminNarrative, AdminCoin, ConfigItem } from "@/types";
import { RadarConfigSection } from "@/components/admin/RadarConfigSection";
import type { RecommendationRule, RuleCondition } from "@/lib/types/recommendation-rule";
import type { HealthWeights, ConfidenceWeights, RecommendationThresholds } from "@/lib/types/rule-version";
import BacktestSection from "./backtest-section";

// Fetch functions
async function fetchNarratives(): Promise<AdminNarrative[]> {
  const response = await fetch("/api/narratives");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchCoins(params?: { limit?: number; offset?: number; q?: string; narrative?: string }): Promise<{ items: AdminCoin[]; total: number }> {
  const url = new URL("/api/coins", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.q) url.searchParams.set("q", params.q);
  if (params?.narrative && params.narrative !== "all") url.searchParams.set("narrative", params.narrative);
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  const total = Number(response.headers.get("X-Total-Count") || "0");
  return { items: data.data, total };
}

async function fetchConfigs(): Promise<ConfigItem[]> {
  const response = await fetch("/api/admin/config");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchLogs(): Promise<unknown[]> {
  const response = await fetch("/api/admin/logs");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function seedData(): Promise<{ message: string }> {
  const response = await fetch(`${window.location.origin}/api/admin/seed`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function refreshData(): Promise<{ message: string }> {
  const response = await fetch(`${window.location.origin}/api/refresh`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function updateSchedulerConfig(config: { enabled: boolean; hour?: number; minute?: number; intervalHours?: number }) {
  const response = await fetch("/api/admin/config/scheduler", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function saveConfig(configType: string, configKey: string, configValue: any, description?: string) {
  const response = await fetch("/api/admin/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ configType, configKey, configValue, description }),
  });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

// Narrative CRUD functions
async function createNarrative(data: { name: string; description?: string }) {
  const response = await fetch("/api/narratives", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function updateNarrative(id: number, data: { name?: string; description?: string; isActive?: boolean }) {
  const response = await fetch(`/api/narratives/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function deleteNarrative(id: number) {
  const response = await fetch(`/api/narratives/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function restoreNarrative(id: number) {
  const response = await fetch(`/api/narratives/${id}/restore`, { method: "POST" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function fetchAuditLog(params?: { entityType?: string; action?: string; q?: string; limit?: number; offset?: number }): Promise<any[]> {
  const url = new URL("/api/admin/audit-log", window.location.origin);
  url.searchParams.set("limit", String(params?.limit ?? 100));
  if (params?.offset) url.searchParams.set("offset", String(params.offset));
  if (params?.entityType) url.searchParams.set("entityType", params.entityType);
  if (params?.action) url.searchParams.set("action", params.action);
  if (params?.q) url.searchParams.set("q", params.q);
  const response = await fetch(url.toString());
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

// Coin CRUD functions
async function createCoin(data: {
  symbol: string;
  name: string;
  binanceSpotSymbol?: string;
  binanceFuturesSymbol?: string;
  coingeckoId?: string;
  narrativeIds?: number[];
}) {
  const response = await fetch("/api/coins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function updateCoin(id: number, data: {
  symbol?: string;
  name?: string;
  binanceSpotSymbol?: string;
  binanceFuturesSymbol?: string;
  coingeckoId?: string;
  isActive?: boolean;
  narrativeIds?: number[];
}) {
  const response = await fetch(`/api/coins/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function deleteCoin(id: number) {
  const response = await fetch(`/api/coins/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function bulkDeleteCoins(ids: number[]) {
  const response = await fetch("/api/admin/coins/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function bulkDeleteNarratives(ids: number[]) {
  const response = await fetch("/api/admin/narratives/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function bulkDeleteEvents(ids: number[]) {
  const response = await fetch("/api/admin/events/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function bulkDeleteAlerts(ids: number[]) {
  const response = await fetch("/api/admin/alerts/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function restoreEvent(id: number) {
  const response = await fetch(`/api/admin/events/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive: true }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function restoreCoin(id: number) {
  const response = await fetch(`/api/coins/${id}/restore`, { method: "POST" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function autoFetchCoin(symbol: string) {
  const response = await fetch(`/api/admin/autofetch?symbol=${encodeURIComponent(symbol)}`);
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function refreshNarrativeData(narrativeId: number): Promise<{ message: string; coinsProcessed: number; totalCoins: number; duration: number }> {
  const response = await fetch(`/api/refresh/narrative/${narrativeId}`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchRuleVersions(): Promise<any[]> {
  const response = await fetch("/api/admin/rule-versions");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

/** ADMIN-PANEL-REORG: rules của một version (query param) — dùng trong Rule Engine panel. */
async function fetchRulesForVersion(versionId: number | null): Promise<any[]> {
  const qs = versionId !== null ? `?versionId=${versionId}` : "";
  const response = await fetch(`/api/admin/recommendation-rules${qs}`);
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function activateRuleVersion(id: number): Promise<{ message: string }> {
  const response = await fetch(`/api/admin/rule-versions/${id}/activate`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function createRuleVersion(data: {
  healthWeights: HealthWeights;
  confidenceWeights: ConfidenceWeights;
  recommendationThresholds: RecommendationThresholds;
  description?: string;
  activateImmediately?: boolean;
}): Promise<any> {
  const response = await fetch("/api/admin/rule-versions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function fetchRecommendationRules(): Promise<RecommendationRule[]> {
  const response = await fetch("/api/admin/recommendation-rules");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function createRecommendationRule(data: {
  priority: number;
  signal: string;
  logicOperator: string;
  conditions: RuleCondition[];
  reasonTemplate: string;
}) {
  const response = await fetch("/api/admin/recommendation-rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function updateRecommendationRule(id: number, data: Partial<{
  priority: number;
  signal: string;
  logicOperator: string;
  conditions: RuleCondition[];
  reasonTemplate: string;
}>) {
  const response = await fetch(`/api/admin/recommendation-rules/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function deactivateRecommendationRule(id: number) {
  const response = await fetch(`/api/admin/recommendation-rules/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function fetchEvents(params?: { coinId?: number; narrativeId?: number; status?: string; q?: string; limit?: number; offset?: number }): Promise<{ items: any[]; total: number }> {
  const url = new URL("/api/events", window.location.origin);
  if (params?.coinId) url.searchParams.set("coinId", String(params.coinId));
  if (params?.narrativeId) url.searchParams.set("narrativeId", String(params.narrativeId));
  if (params?.status) url.searchParams.set("status", params.status);
  if (params?.q) url.searchParams.set("q", params.q);
  url.searchParams.set("limit", String(params?.limit ?? 50));
  url.searchParams.set("offset", String(params?.offset ?? 0));
  const response = await fetch(url.toString());
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  const total = Number(response.headers.get("X-Total-Count") || "0");
  return { items: data.data, total };
}

async function createEvent(data: any) {
  const response = await fetch("/api/admin/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function updateEvent(id: number, data: any) {
  const response = await fetch(`/api/admin/events/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function deactivateEvent(id: number) {
  const response = await fetch(`/api/admin/events/${id}`, { method: "DELETE" });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function fetchAlertRules(): Promise<any[]> {
  const response = await fetch("/api/admin/alerts/rules");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchAlertHistory(): Promise<any[]> {
  const response = await fetch("/api/admin/alerts/history");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function evaluateAlerts(ruleId?: number) {
  const url = ruleId ? `/api/admin/alerts/evaluate?ruleId=${ruleId}` : "/api/admin/alerts/evaluate";
  const response = await fetch(url, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function dryRunRuleVersion(versionId: number) {
  const response = await fetch(`/api/admin/rule-versions/${versionId}/dry-run`, { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function syncTokenUnlocks() {
  const response = await fetch("/api/admin/events/sync-unlocks", { method: "POST" });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function createAlertRule(data: any) {
  const response = await fetch("/api/admin/alerts/rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function acknowledgeAlert(historyId: number, acknowledgedBy: string) {
  const response = await fetch(`/api/admin/alerts/${historyId}/acknowledge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acknowledgedBy }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function resetFlaggedAlerts(acknowledgedBy = "admin") {
  const response = await fetch("/api/admin/alerts/bulk-reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acknowledgedBy }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data as { processed: number; acknowledgedBy: string };
}

async function updateAlertRule(id: number, data: any) {
  const response = await fetch(`/api/admin/alerts/rules/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error);
  return result.data;
}

async function deleteAlertRule(id: number) {
  const response = await fetch(`/api/admin/alerts/rules/${id}`, {
    method: "DELETE",
  });
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchRuleEffectiveness(): Promise<any[]> {
  const response = await fetch("/api/admin/analytics/rule-effectiveness");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

async function fetchNarrativePerformance(): Promise<any[]> {
  const response = await fetch("/api/admin/analytics/narrative-performance");
  const data = await response.json();
  if (!data.success) throw new Error(data.error);
  return data.data;
}

type TabType =
  | "narratives"
  | "coins"
  | "config"
  | "logs"
  | "rule-engine"
  | "events"
  | "alerts"
  | "analytics"
  | "chat-report"
  | "radar-config"
  | "auth"
  | "accounts"
  | "llm"
  | "backtest"
  | "audit";

/**
 * AUTH-01 + Panel re-org — tabs grouped into modules rendered as icon cards
 * above the tab bar. Grouping:
 *   DATA        → narratives, coins, events
 *   RULES       → rules, rule-versions, alerts
 *   OPS         → config (scheduler), logs, analytics, chat-report
 *   ACCESS      → auth (login toggle + admin account)
 */
const ADMIN_MODULES: {
  id: string;
  label: string;
  description: string;
  icon: typeof Settings;
  tabs: { id: TabType; label: string }[];
}[] = [
  {
    id: "access",
    label: "Truy cập & Xác thực",
    description: "Đăng nhập admin, chế độ yêu cầu đăng nhập, quản trị tài khoản",
    icon: LockKeyhole,
    tabs: [
      { id: "auth", label: "Auth" },
      { id: "accounts", label: "Accounts" },
    ],
  },
  {
    id: "data",
    label: "Dữ liệu & Sự kiện",
    description: "Quản lý narratives, coins và rủi ro sự kiện",
    icon: Database,
    tabs: [
      { id: "narratives", label: "Narratives" },
      { id: "coins", label: "Coins" },
      { id: "events", label: "Events" },
    ],
  },
  {
    id: "rules",
    label: "Quy tắc & Cảnh báo",
    description: "Rule engine (rules + versions), ngưỡng cảnh báo",
    icon: Gavel,
    tabs: [
      { id: "rule-engine", label: "Rule Engine" },
      { id: "alerts", label: "Alerts" },
    ],
  },
  {
    id: "ops",
    label: "Vận hành",
    description: "Scheduler, logs, analytics, chat report",
    icon: RefreshCw,
    tabs: [
      { id: "config", label: "Config" },
      { id: "radar-config", label: "Radar & Catalyst" },
      { id: "logs", label: "Logs" },
      { id: "llm", label: "LLM Health" },
      { id: "backtest", label: "Backtest" },
      { id: "analytics", label: "Analytics" },
      { id: "chat-report", label: "Chat Report" },
      { id: "audit", label: "Audit Log" },
    ],
  },
];

/**
 * AUTH-01 — Auth settings inside the Access module: global user-auth toggle
 * (persisted in app_settings, key "auth_enabled") + admin entry point.
 */
function AuthSettingsSection() {
  const { data, isLoading } = useQuery({
    queryKey: ["auth", "settings"],
    queryFn: async () => {
      const response = await fetch("/api/auth/settings");
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as { authEnabled: boolean };
    },
  });
  const queryClient = useQueryClient();
  const toggleMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const response = await fetch("/api/auth/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as { authEnabled: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auth", "settings"] });
    },
  });

  const authEnabled = data?.authEnabled ?? false;

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-cyan-400" />
        <h3 className="text-lg font-semibold text-white">Access & Authentication</h3>
      </div>

      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-white">
                Yêu cầu đăng nhập cho người dùng
              </span>
              {toggleMutation.isError && (
                <span className="text-xs text-red-400">
                  {toggleMutation.error instanceof Error
                    ? toggleMutation.error.message
                    : "Lỗi khi lưu"}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 max-w-xl">
              Khi bật, mọi trang và API (trừ trang đăng nhập và auth APIs) sẽ yêu cầu người dùng
              đăng nhập trước khi truy cập. Khi tắt, website vẫn công khai như mặc định.
            </p>
          </div>
          <button
            type="button"
            disabled={isLoading || toggleMutation.isPending}
            onClick={() => toggleMutation.mutate(!authEnabled)}
            aria-pressed={authEnabled}
            className={`relative inline-flex h-7 w-12 flex-shrink-0 items-center rounded-full transition-colors ${
              authEnabled ? "bg-cyan-500" : "bg-slate-600"
            } disabled:opacity-50`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                authEnabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-700">
          <span className="text-xs text-slate-400">Trạng thái hiện tại:</span>
          {authEnabled ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-green-400">
              <ToggleRight className="h-3.5 w-3.5" />
              BẬT — yêu cầu đăng nhập
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-300">
              <ToggleLeft className="h-3.5 w-3.5" />
              TẮT — truy cập công khai
            </span>
          )}
          <a
            href="/admin/login"
            className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2 ml-auto"
          >
            Trang đăng nhập admin →
          </a>
        </div>
      </div>
    </div>
  );
}

/**
 * ACC-MGMT — Account management inside the Access module.
 *   (A) End-user accounts: full CRUD (create, toggle active, reset password,
 *       delete). End-user registration is public via /register (no email
 *       verification — account works immediately).
 *   (B) Admin accounts: superadmin-only via API guard (role resolved from DB
 *       since the session payload doesn't carry it); 403 → info notice here.
 */
/**
 * LLM-01 — LLM Monitor tab: live provider outcomes (ring buffer), google
 * key pool state (GKEY-01) and the 7-day llm/template publication ratio.
 * Read-only diagnostics — no mutations.
 */
function LlmMonitorSection() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "llm", "status"],
    queryFn: async () => {
      const response = await fetch("/api/admin/llm/status");
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as {
        live: { bufferSize: number; dropped: number; outcomes: { at: string; provider: string; model: string; source: string; ok: boolean; status: number; durationMs: number; keyHint?: string; error?: string }[] };
        tiers: { provider: string; calls: number; ok: number; fail: number; lastStatus: number | null; lastOkAt: string | null; lastFailAt: string | null; avgDurationMs: number | null }[];
        googlePool: { total: number; available: number; failed: number; perKey: { suffix: string; lastStatus: number | null; successCount: number; failCount: number; cooling: boolean }[] };
      };
    },
    refetchInterval: 30_000,
  });

  if (isLoading) {
    return (
      <div className="p-4 md:p-6">
        <p className="text-sm text-slate-400">Đang tải trạng thái LLM…</p>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="p-4 md:p-6">
        <p className="text-sm text-red-400">
          Không tải được trạng thái LLM: {(error as Error)?.message ?? "không có dữ liệu"}
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex items-center gap-2">
        <Activity className="h-5 w-5 text-cyan-400" />
        <h3 className="text-lg font-semibold text-white">LLM Monitor</h3>
        <span className="text-xs text-slate-500">
          cập nhật tự động mỗi 30s · buffer {data.live.bufferSize} cuộc gọi gần nhất
        </span>
      </div>

      {/* Tier aggregates */}
      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5">
        <h4 className="text-sm font-semibold text-white mb-3">Hiệu suất theo tier (window hiện tại)</h4>
        {data.tiers.length === 0 ? (
          <p className="text-xs text-slate-500">
            Chưa có cuộc gọi LLM nào kể từ khi server khởi động. Gọi một lần refresh/publish hoặc dùng chat để thấy dữ liệu.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-700">
                  <th className="py-2 pr-3">Tier</th>
                  <th className="py-2 pr-3">Calls</th>
                  <th className="py-2 pr-3">OK</th>
                  <th className="py-2 pr-3">Fail</th>
                  <th className="py-2 pr-3">Last status</th>
                  <th className="py-2 pr-3">Avg ms</th>
                  <th className="py-2">Lần OK cuối</th>
                </tr>
              </thead>
              <tbody>
                {data.tiers.map((t) => (
                  <tr key={t.provider} className="border-b border-slate-800 last:border-0">
                    <td className="py-2 pr-3 font-mono text-slate-200">{t.provider}</td>
                    <td className="py-2 pr-3 text-slate-300">{t.calls}</td>
                    <td className="py-2 pr-3 text-green-400">{t.ok}</td>
                    <td className="py-2 pr-3 text-red-400">{t.fail}</td>
                    <td className="py-2 pr-3 font-mono text-slate-400">{t.lastStatus ?? "—"}</td>
                    <td className="py-2 pr-3 font-mono text-slate-400">{t.avgDurationMs ?? "—"}</td>
                    <td className="py-2 text-slate-500 text-xs">{t.lastOkAt ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Google key pool */}
      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5">
        <h4 className="text-sm font-semibold text-white mb-3">
          Google key pool (GKEY-01) — {data.googlePool.available}/{data.googlePool.total} khả dụng
        </h4>
        {data.googlePool.perKey.length === 0 ? (
          <p className="text-xs text-slate-500">Chưa cấu hình GOOGLE_AI_API_KEY(S).</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {data.googlePool.perKey.map((k) => (
              <span
                key={k.suffix}
                title={`lastStatus=${k.lastStatus ?? "—"} ok=${k.successCount} fail=${k.failCount}`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border ${
                  k.cooling
                    ? "bg-red-900/30 text-red-300 border-red-800/50"
                    : "bg-green-900/30 text-green-300 border-green-800/50"
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${k.cooling ? "bg-red-400" : "bg-green-400"}`} />
                {k.suffix} · ok {k.successCount} / fail {k.failCount}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Long-term ratio pointer (kept out of this endpoint on purpose —
          the DB aggregation made the route take minutes on the dev DB). */}
      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5">
        <h4 className="text-sm font-semibold text-white mb-2">Tỷ lệ LLM / Template dài hạn</h4>
        <p className="text-xs text-slate-400">
          Xem breakdown theo ngày ở tab <strong className="text-slate-200">Analytics</strong> (Square analytics, dữ liệu DB đầy đủ).
        </p>
      </div>

      {/* Recent outcomes */}
      <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 md:p-5">
        <h4 className="text-sm font-semibold text-white mb-3">Cuộc gọi gần nhất (live)</h4>
        {data.live.outcomes.length === 0 ? (
          <p className="text-xs text-slate-500">Chưa có cuộc gọi nào trong buffer.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-700">
                  <th className="py-2 pr-3">Thời điểm</th>
                  <th className="py-2 pr-3">Nguồn</th>
                  <th className="py-2 pr-3">Tier</th>
                  <th className="py-2 pr-3">Model</th>
                  <th className="py-2 pr-3">Kết quả</th>
                  <th className="py-2">Lỗi</th>
                </tr>
              </thead>
              <tbody>
                {data.live.outcomes.slice(0, 20).map((o, i) => (
                  <tr key={`${o.at}-${i}`} className="border-b border-slate-800 last:border-0">
                    <td className="py-1.5 pr-3 font-mono text-slate-500">{o.at.slice(11, 19)}</td>
                    <td className="py-1.5 pr-3 text-slate-400">{o.source}</td>
                    <td className="py-1.5 pr-3 font-mono text-slate-300">{o.provider}</td>
                    <td className="py-1.5 pr-3 font-mono text-slate-500">{o.model}</td>
                    <td className={`py-1.5 pr-3 font-medium ${o.ok ? "text-green-400" : "text-red-400"}`}>
                      {o.ok ? "OK" : `FAIL ${o.status || "transport"}`}
                    </td>
                    <td className="py-1.5 text-slate-600 truncate max-w-[280px]" title={o.error}>
                      {o.error ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── RADAR-06: card "Catalyst sync" (tab Analytics, module OPS) ───
// Ops thấy ngay nguồn nào chết (announcement/RSS/unlock) mà không phải query
// app_settings.catalyst.sync bằng SQL. GET /api/admin/catalyst/sync đã hợp các
// scope (announcements 5m / news 15m / unlocks 60m) và trả lần chạy mới nhất của
// từng nguồn + số fact đã lưu + lỗi.

interface CatalystSyncSourceRow {
  name: string;
  label: string;
  scope: string;
  lastRunAt: string | null;
  fetched: number;
  stored: number;
  skipped: number;
  failing: boolean;
  error: string | null;
  // RADAR-06-STALE — quá hạn nhịp scope hoặc 2 lượt liền 0 fact.
  stale: boolean;
  staleReasons: Array<"overdue" | "zero_facts">;
  minutesLate: number | null;
  minutesSince: number | null;
  emptyStreak: number;
}

interface CatalystSyncData {
  info: {
    state: "never_synced" | "sources_failed" | "synced";
    lastSyncAt: string | null;
    failedSources: string[];
    checkedSources: string[];
  };
  sources: CatalystSyncSourceRow[];
  staleCount?: number;
  // Tổng fact còn hạn trong catalyst_events (không phải upsert của lần chạy cuối).
  live?: {
    total: number;
    bySource: Array<{ source: string; label: string; live: number }>;
    error?: string;
  };
}

function CatalystSyncSection() {
  const { data, isLoading, error } = useQuery<CatalystSyncData>({
    queryKey: ["admin", "catalyst-sync", "status"],
    queryFn: async () => {
      const res = await fetch("/api/admin/catalyst/sync");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as CatalystSyncData;
    },
    refetchInterval: 60_000,
  });

  const fmtTime = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString("vi-VN", { hour12: false, timeZone: "Asia/Ho_Chi_Minh" }) : "—";

  const info = data?.info;
  const rows = data?.sources ?? [];
  const failing = rows.filter((row) => row.failing);
  const stale = rows.filter((row) => row.stale);

  const staleDetail = (row: CatalystSyncSourceRow) =>
    [
      row.staleReasons.includes("zero_facts") ? `0 fact ${row.emptyStreak} lượt liền` : null,
      row.staleReasons.includes("overdue")
        ? row.minutesSince === null
          ? "chưa có lần chạy nào"
          : `quá hạn ${row.minutesLate ?? 0} phút`
        : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const stateBadge = () => {
    if (!info) return <Badge variant="neutral">—</Badge>;
    if (info.state === "never_synced") return <Badge variant="warning">Chưa đồng bộ nguồn</Badge>;
    if (info.state === "sources_failed") return <Badge variant="danger">Tất cả nguồn lỗi</Badge>;
    if (failing.length > 0) return <Badge variant="warning">{failing.length} nguồn lỗi</Badge>;
    if (stale.length > 0) return <Badge variant="danger">{stale.length} nguồn STALE</Badge>;
    return <Badge variant="success">Nguồn OK</Badge>;
  };

  return (
    <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-3 sm:p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Zap className="h-5 w-5 text-violet-400" />
          <h3 className="text-base font-semibold text-white">Catalyst sync</h3>
          {stateBadge()}
          <span title="Tổng fact còn hạn trong catalyst_events (mọi nguồn)">
            <Badge variant="neutral">
              Fact còn hạn: {data?.live?.error ? "?" : (data?.live?.total ?? 0)}
            </Badge>
          </span>
        </div>
        <p className="text-xs text-slate-500">
          Lần sync mới nhất: {fmtTime(info?.lastSyncAt)} · tự cập nhật mỗi 60s
        </p>
      </div>

      {data?.live && data.live.bySource.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
          {data.live.bySource.map((row) => (
            <span
              key={row.source}
              className="rounded border border-slate-700 bg-slate-900/60 px-2 py-0.5"
              title={`Source ${row.source} trong catalyst_events còn hạn (expires_at > now)`}
            >
              {row.label}: <span className="text-slate-200">{row.live}</span>
            </span>
          ))}
        </div>
      )}
      {data?.live?.error ? (
        <p className="break-words text-[11px] leading-relaxed text-yellow-400">
          Không đếm được fact còn hạn: {data.live.error}
        </p>
      ) : null}

      {isLoading ? (
        <div className="py-6 text-center">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : error ? (
        <p className="text-xs text-red-300">
          {error instanceof Error ? error.message : "Không đọc được trạng thái catalyst."}
        </p>
      ) : rows.length === 0 ? (
        <div className="text-xs text-slate-400 space-y-1">
          <p>Chưa có lần sync nào được ghi nhận.</p>
          <p className="text-slate-500">
            Kiểm tra job FastAPI (<code className="text-slate-400">catalyst_announcements</code>,
            <code className="text-slate-400"> catalyst_news</code>,
            <code className="text-slate-400"> catalyst_unlocks</code>) và trạng thái bật/nhịp trong
            Admin → Vận hành → Radar &amp; Catalyst. Chạy tay:
            POST /api/admin/catalyst/sync.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-[11px] sm:text-xs">
            <thead>
              <tr className="text-slate-500 text-left border-b border-slate-700">
                <th className="py-1.5 pr-3 font-medium">Nguồn</th>
                <th className="py-1.5 pr-3 font-medium">Scope</th>
                <th className="py-1.5 pr-3 font-medium">Lần chạy cuối</th>
                <th className="py-1.5 pr-3 font-medium text-right">Lấy</th>
                <th
                  className="py-1.5 pr-3 font-medium text-right"
                  title="Số fact upsert trong lần chạy gần nhất (gồm cả update dòng đã có), không phải tổng còn hạn"
                >
                  Lưu (lần cuối)
                </th>
                <th
                  className="py-1.5 font-medium"
                  title="STALE = quá hạn nhịp (announcement 5', RSS 15', unlock 60') hoặc 2 lượt liền 0 fact"
                >
                  Trạng thái
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.name} className="border-b border-slate-800/60 last:border-0">
                  <td className="py-1.5 pr-3 text-slate-200">
                    {row.label}
                    <span className="ml-1.5 text-[10px] text-slate-600">{row.name}</span>
                  </td>
                  <td className="py-1.5 pr-3 text-slate-400">{row.scope}</td>
                  <td className="py-1.5 pr-3 text-slate-400">{fmtTime(row.lastRunAt)}</td>
                  <td className="py-1.5 pr-3 text-right text-slate-300">{row.fetched}</td>
                  <td className="py-1.5 pr-3 text-right text-slate-300">{row.stored}</td>
                  <td className="py-1.5">
                    {row.failing ? (
                      <span className="break-words text-red-300" title={row.error ?? undefined}>
                        LỖI · {row.error ?? "không rõ"}
                      </span>
                    ) : row.stale ? (
                      <span
                        className="font-semibold text-red-300"
                        title="Nguồn không lỗi nhưng không còn cập nhật đủ nhịp — kiểm tra feed/adapter"
                      >
                        STALE{staleDetail(row) ? ` · ${staleDetail(row)}` : ""}
                      </span>
                    ) : (
                      <span className="text-green-400">OK</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── RADAR-06-COVERAGE: card "Catalyst coverage" (tab Analytics) ───
// % outlier radar có ít nhất một catalyst, tách nguồn (announcement/RSS/unlock)
// và loại outlier, kèm danh sách outlier không catalyst để đọc tay. Chỉ đọc
// signal ledger + catalyst_events — không gọi mạng.

interface CatalystCoverageGroup {
  key: string;
  label: string;
  total: number;
  covered: number;
  coveragePct: number | null;
  bySource: { announcement: number; rss: number; unlock: number };
  sourcePct: { announcement: number | null; rss: number | null; unlock: number | null };
}

interface CatalystCoverageData {
  generatedAt: string;
  totalSignals: number;
  outliers: number;
  factsAvailable: number;
  totals: CatalystCoverageGroup;
  bySide: CatalystCoverageGroup[];
  gaps: Array<{
    symbol: string;
    side: string;
    bias: string;
    score: number;
    at: string;
    occurrences: number;
  }>;
  gapTotal: number;
  note: string;
}

function CatalystCoverageSection() {
  const { data, isLoading, error } = useQuery<CatalystCoverageData>({
    queryKey: ["admin", "catalyst-coverage"],
    queryFn: async () => {
      const res = await fetch("/api/admin/catalyst/coverage");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as CatalystCoverageData;
    },
    refetchInterval: 5 * 60_000,
  });

  const fmtTime = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString("vi-VN", { hour12: false, timeZone: "Asia/Ho_Chi_Minh" }) : "—";

  const totals = data?.totals;
  const coverageVariant =
    totals?.coveragePct === null || totals?.coveragePct === undefined
      ? "neutral"
      : totals.coveragePct >= 50
        ? "success"
        : totals.coveragePct >= 25
          ? "warning"
          : "danger";

  const sourceCell = (count: number, pct: number | null) =>
    count > 0 ? `${count} (${pct ?? "—"}%)` : "—";

  return (
    <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <BarChart3 className="h-5 w-5 text-cyan-400" />
          <h3 className="text-base font-semibold text-white">Catalyst coverage</h3>
          <Badge variant={coverageVariant}>
            {totals?.coveragePct ?? "—"}% outlier có catalyst
          </Badge>
        </div>
        <p className="text-[11px] text-slate-500 sm:text-xs">
          {data?.outliers ?? 0} outlier / {data?.totalSignals ?? 0} tín hiệu ·{" "}
          {data?.factsAvailable ?? 0} fact còn hạn · tự cập nhật mỗi 5 phút
        </p>
      </div>

      {isLoading ? (
        <div className="py-6 text-center">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : error ? (
        <p className="text-xs text-red-300">
          {error instanceof Error ? error.message : "Không đọc được báo cáo độ phủ."}
        </p>
      ) : !data || data.outliers === 0 ? (
        <div className="text-xs text-slate-400 space-y-1">
          <p>Chưa có outlier nào trong signal ledger.</p>
          <p className="text-slate-500">
            Ledger ghi cohort radar mỗi 30 phút khi có tín hiệu; cần ít nhất một cohort 1h đủ tuổi để
            báo cáo có mẫu.
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[11px] sm:text-xs">
              <thead>
                <tr className="text-slate-500 text-left border-b border-slate-700">
                  <th className="py-1.5 pr-3 font-medium">Nhóm</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Outlier</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Có catalyst</th>
                  <th className="py-1.5 pr-3 font-medium text-right">% phủ</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Announcement</th>
                  <th className="py-1.5 pr-3 font-medium text-right">RSS</th>
                  <th className="py-1.5 font-medium text-right">Unlock</th>
                </tr>
              </thead>
              <tbody className="text-slate-300">
                {[data.totals, ...data.bySide].map((group) => (
                  <tr key={group.key} className="border-b border-slate-800/60 last:border-0">
                    <td className={group.key === "all" ? "py-1.5 pr-3 font-medium text-slate-100" : "py-1.5 pr-3"}>
                      {group.label}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{group.total}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{group.covered}</td>
                    <td
                      className={
                        "py-1.5 pr-3 text-right tabular-nums " +
                        ((group.coveragePct ?? 0) >= 50
                          ? "text-green-400"
                          : (group.coveragePct ?? 0) >= 25
                            ? "text-yellow-400"
                            : "text-red-300")
                      }
                    >
                      {group.coveragePct === null ? "—" : `${group.coveragePct}%`}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-slate-400">
                      {sourceCell(group.bySource.announcement, group.sourcePct.announcement)}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-slate-400">
                      {sourceCell(group.bySource.rss, group.sourcePct.rss)}
                    </td>
                    <td className="py-1.5 text-right tabular-nums text-slate-400">
                      {sourceCell(group.bySource.unlock, group.sourcePct.unlock)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-slate-200">
                Outlier không có catalyst để đọc tay
              </h4>
              <span className="text-[11px] text-slate-500">
                {data.gapTotal} symbol · hiện {data.gaps.length}
              </span>
            </div>
            {data.gaps.length === 0 ? (
              <p className="text-xs text-green-400">Mọi outlier trong cửa sổ ledger đều có ít nhất một catalyst.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-[11px] sm:text-xs">
                  <thead>
                    <tr className="text-slate-500 text-left border-b border-slate-700">
                      <th className="py-1.5 pr-3 font-medium">Coin</th>
                      <th className="py-1.5 pr-3 font-medium">Loại</th>
                      <th className="py-1.5 pr-3 font-medium">Bias</th>
                      <th className="py-1.5 pr-3 font-medium text-right">Score</th>
                      <th className="py-1.5 pr-3 font-medium">Lần cuối</th>
                      <th className="py-1.5 font-medium text-right">Số lần</th>
                    </tr>
                  </thead>
                  <tbody className="text-slate-300">
                    {data.gaps.map((gap) => (
                      <tr key={gap.symbol} className="border-b border-slate-800/60 last:border-0">
                        <td className="py-1.5 pr-3 font-mono text-slate-200">${gap.symbol}</td>
                        <td className="py-1.5 pr-3 text-slate-400">{gap.side}</td>
                        <td className="py-1.5 pr-3 text-slate-400">{gap.bias}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{gap.score}</td>
                        <td className="py-1.5 pr-3 text-slate-400">{fmtTime(gap.at)}</td>
                        <td className="py-1.5 text-right tabular-nums text-slate-400">{gap.occurrences}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-slate-500">{data.note}</p>
        </>
      )}
    </div>
  );
}

// ─── SQ-MOVERS Phase 4: card "Top Movers Pipeline" (tab Analytics, module OPS) ───
// Status lần chạy cuối đọc từ square_pipeline_executions (trigger MOVERS_CRON /
// MOVERS_MANUAL — do movers pipeline ghi riêng, không lẫn với luồng setup).
// Nút dry-run chỉ collect + sinh content xem trước (không persist/publish);
// nút chạy thật vẫn idempotent per-coin (coin đã đăng hôm nay → bỏ qua).

interface MoversStatusPost {
  id: number;
  symbol: string | null;
  kind: "GAINER" | "LOSER";
  status: string;
  llmUsed: boolean;
  publishedAt: string | null;
  externalPostId: string | null;
  errorCode: string | null;
}

interface MoversStatusData {
  lastExecution: {
    id: number;
    startedAt: string;
    completedAt: string | null;
    triggerType: string;
    durationMs: number | null;
    published: number;
    failed: number;
    deduplicated: number;
    quotaBlocked: number;
    llmUsedCount: number;
    templateFallbackCount: number;
    quotaRemainingStart: number | null;
    quotaRemainingEnd: number | null;
    errorSummary: { errors: string[]; error_count: number } | null;
  } | null;
  today: {
    date: string;
    publishedCount: number;
    failedCount: number;
    posts: MoversStatusPost[];
  };
  quota: { postsPublished: number; postsRemaining: number; dailyHardCap: number; warningThreshold: boolean };
  scheduler: { enabled: boolean; hour: number; minute: number };
}

interface MoversRunDetail {
  symbol: string;
  kind: "GAINER" | "LOSER";
  rank: number;
  result: string;
  llmUsed: boolean;
  errorCode?: string;
  preview?: { title: string; text: string };
}

interface MoversRunResult {
  ok: boolean;
  dryRun: boolean;
  skipped?: string;
  postsPublished: number;
  postsFailed: number;
  postsDeduped: number;
  postsQuotaBlocked: number;
  details: MoversRunDetail[];
  errors: string[];
}

function MoversPipelineSection() {
  const queryClientMP = useQueryClient();
  const [dryRunResult, setDryRunResult] = useState<MoversRunResult | null>(null);

  const statusQuery = useQuery({
    queryKey: ["admin", "square-movers", "status"],
    queryFn: async () => {
      const res = await fetch("/api/admin/square/movers");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as MoversStatusData;
    },
    refetchInterval: 60_000,
  });

  const dryRunMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/square/movers?dryRun=1&trigger=manual", { method: "POST" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as MoversRunResult;
    },
    onSuccess: (data) => setDryRunResult(data),
  });

  const runMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/square/movers?trigger=manual", { method: "POST" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as MoversRunResult;
    },
    onSuccess: () => {
      setDryRunResult(null);
      queryClientMP.invalidateQueries({ queryKey: ["admin", "square-movers", "status"] });
    },
  });

  const data = statusQuery.data;
  const last = data?.lastExecution ?? null;
  const busy = dryRunMutation.isPending || runMutation.isPending;

  const fmtTime = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString("vi-VN", { hour12: false, timeZone: "Asia/Ho_Chi_Minh" }) : "—";

  const resultBadge = (r: string) => {
    if (r === "PUBLISHED") return <Badge variant="success">ĐÃ ĐĂNG</Badge>;
    if (r === "DRY_RUN") return <Badge variant="default">SẼ ĐĂNG</Badge>;
    if (r === "DUPLICATE") return <Badge variant="warning">TRÙNG</Badge>;
    if (r === "QUOTA_BLOCKED") return <Badge variant="warning">QUOTA</Badge>;
    return <Badge variant="danger">LỖI</Badge>;
  };

  const stat = (label: string, value: string, cls: string) => (
    <div className="bg-slate-900/60 border border-slate-700 rounded p-3">
      <p className="text-xs text-slate-500 mb-1">{label}</p>
      <p className={`text-lg font-semibold ${cls}`}>{value}</p>
    </div>
  );

  return (
    <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-cyan-400" />
          <h3 className="text-base font-semibold text-white">Top Movers Pipeline</h3>
          {data?.scheduler.enabled ? (
            <Badge variant="default">
              Cron {String(data.scheduler.hour).padStart(2, "0")}:{String(data.scheduler.minute).padStart(2, "0")}
            </Badge>
          ) : (
            <Badge variant="neutral">Scheduler tắt</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => dryRunMutation.mutate()} disabled={busy}>
            {dryRunMutation.isPending ? "Đang chạy thử…" : "Chạy thử (dry-run)"}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (
                window.confirm(
                  "Đăng thật các bài Top Movers lên Binance Square? Coin đã đăng hôm nay sẽ tự bị bỏ qua (idempotency)."
                )
              )
                runMutation.mutate();
            }}
            disabled={busy}
          >
            {runMutation.isPending ? "Đang đăng…" : "Chạy thật"}
          </Button>
        </div>
      </div>

      {statusQuery.isLoading ? (
        <div className="py-6 text-center">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {stat("Đã đăng hôm nay", `${data?.today.publishedCount ?? 0}/6`, "text-green-400")}
            {stat("Lần chạy cuối: đăng", `${last?.published ?? 0} · lỗi ${last?.failed ?? 0}`, "text-white")}
            {stat(
              "Quota còn lại",
              `${data?.quota.postsRemaining ?? "—"}/${data?.quota.dailyHardCap ?? 100}`,
              data?.quota.warningThreshold ? "text-yellow-400" : "text-white"
            )}
            {stat("LLM / Template (lần cuối)", last ? `${last.llmUsedCount}/${last.templateFallbackCount}` : "—", "text-cyan-400")}
          </div>
          <p className="text-xs text-slate-500">
            {last
              ? `Lần chạy cuối: ${fmtTime(last.startedAt)} · ${
                  last.triggerType === "MOVERS_MANUAL" ? "trigger tay" : "cron"
                } · ${last.durationMs != null ? `${(last.durationMs / 1000).toFixed(1)}s` : "?"}`
              : "Chưa có lần chạy nào được ghi nhận."}
          </p>
          {last?.errorSummary?.errors && last.errorSummary.errors.length > 0 && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded p-2 space-y-0.5">
              {last.errorSummary.errors.slice(0, 5).map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
          {data && data.today.posts.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {data.today.posts.map((p) => (
                <span
                  key={p.id}
                  className={`text-xs px-2 py-1 rounded border ${
                    p.status === "PUBLISHED"
                      ? "border-green-500/40 bg-green-500/10 text-green-300"
                      : p.status === "FAILED"
                      ? "border-red-500/40 bg-red-500/10 text-red-300"
                      : "border-slate-600 bg-slate-800 text-slate-400"
                  }`}
                >
                  ${p.symbol ?? "?"} {p.kind === "GAINER" ? "▲" : "▼"} · {p.status} · {p.llmUsed ? "LLM" : "Template"}
                  {p.errorCode ? ` · ${p.errorCode}` : ""}
                </span>
              ))}
            </div>
          )}
        </>
      )}

      {dryRunResult && (
        <div className="border border-cyan-500/30 bg-cyan-500/5 rounded p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-white">Kết quả dry-run (không đăng thật)</h4>
            <Button variant="ghost" size="sm" onClick={() => setDryRunResult(null)}>
              Ẩn
            </Button>
          </div>
          {dryRunResult.skipped && (
            <p className="text-xs text-yellow-400">Bỏ qua: {dryRunResult.skipped}</p>
          )}
          <p className="text-xs text-slate-400">
            Sẽ đăng: {dryRunResult.details.filter((d) => d.result === "DRY_RUN").length} · trùng hôm nay:{" "}
            {dryRunResult.postsDeduped} · quota chặn: {dryRunResult.postsQuotaBlocked}
          </p>
          <div className="space-y-1">
            {dryRunResult.details.map((d) => (
              <div key={`${d.kind}-${d.symbol}`} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono text-slate-200">${d.symbol}</span>
                <span className={d.kind === "GAINER" ? "text-green-400" : "text-red-400"}>
                  {d.kind === "GAINER" ? "▲" : "▼"} #{d.rank}
                </span>
                {resultBadge(d.result)}
                <Badge variant={d.llmUsed ? "default" : "neutral"}>{d.llmUsed ? "LLM" : "Template"}</Badge>
                {d.errorCode && <span className="text-red-400">{d.errorCode}</span>}
                {d.preview && (
                  <details className="w-full">
                    <summary className="cursor-pointer text-cyan-400">Xem trước nội dung</summary>
                    <p className="whitespace-pre-wrap text-slate-300 bg-slate-900/60 border border-slate-700 rounded p-2 mt-1">
                      <strong className="text-white">{d.preview.title}</strong>
                      {"\n"}
                      {d.preview.text}
                    </p>
                  </details>
                )}
              </div>
            ))}
          </div>
          {dryRunResult.errors.length > 0 && (
            <div className="text-xs text-red-300">
              {dryRunResult.errors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {(dryRunMutation.isError || runMutation.isError || statusQuery.isError) && (
        <p className="text-xs text-red-400">
          Lỗi: {((dryRunMutation.error ?? runMutation.error ?? statusQuery.error) as Error | null)?.message}
        </p>
      )}
      {runMutation.data && (
        <p className="text-xs text-slate-400">
          Chạy thật vừa xong: đăng {runMutation.data.postsPublished} · lỗi {runMutation.data.postsFailed} · trùng{" "}
          {runMutation.data.postsDeduped}
          {runMutation.data.skipped ? ` · skip: ${runMutation.data.skipped}` : ""}
        </p>
      )}
    </div>
  );
}

function AccountsSection() {
  const queryClient = useQueryClient();
  const [newUser, setNewUser] = useState({ username: "", displayName: "", password: "" });
  const [newAdmin, setNewAdmin] = useState({ username: "", displayName: "", password: "" });
  const [formError, setFormError] = useState<string | null>(null);

  const { data: users, isLoading: usersLoading, error: usersError } = useQuery({
    queryKey: ["admin", "acc-users"],
    queryFn: async () => {
      const response = await fetch("/api/admin/users");
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as {
        id: number;
        username: string;
        displayName: string | null;
        isActive: boolean;
        lastLoginAt: string | null;
        createdAt: string;
      }[];
    },
  });

  const { data: admins, isLoading: adminsLoading, error: adminsError } = useQuery({
    queryKey: ["admin", "acc-admins"],
    queryFn: async () => {
      const response = await fetch("/api/admin/admins");
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data as {
        id: number;
        username: string;
        displayName: string | null;
        role: string;
        isActive: boolean;
        lastLoginAt: string | null;
        createdAt: string;
      }[];
    },
  });
  const adminsForbidden = adminsError instanceof Error;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "acc-users"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "acc-admins"] });
  };

  const createUserMutation = useMutation({
    mutationFn: async () => {
      setFormError(null);
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newUser),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: () => {
      setNewUser({ username: "", displayName: "", password: "" });
      invalidate();
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Lỗi khi tạo user"),
  });

  const createAdminMutation = useMutation({
    mutationFn: async () => {
      setFormError(null);
      const response = await fetch("/api/admin/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newAdmin),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: () => {
      setNewAdmin({ username: "", displayName: "", password: "" });
      invalidate();
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Lỗi khi tạo admin"),
  });

  const toggleUserMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: number; isActive: boolean }) => {
      const response = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const resetUserPasswordMutation = useMutation({
    mutationFn: async ({ id, password }: { id: number; password: string }) => {
      const response = await fetch(`/api/admin/users/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const deleteUserMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await fetch(`/api/admin/users/${id}`, { method: "DELETE" });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const toggleAdminMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: number; isActive: boolean }) => {
      const response = await fetch(`/api/admin/admins/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const setAdminRoleMutation = useMutation({
    mutationFn: async ({ id, role }: { id: number; role: string }) => {
      const response = await fetch(`/api/admin/admins/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const resetAdminPasswordMutation = useMutation({
    mutationFn: async ({ id, password }: { id: number; password: string }) => {
      const response = await fetch(`/api/admin/admins/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const deleteAdminMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await fetch(`/api/admin/admins/${id}`, { method: "DELETE" });
      const json = await response.json();
      if (!json.success) throw new Error(json.error);
      return json.data;
    },
    onSuccess: invalidate,
  });

  const fmtDate = (d: string | null) =>
    d ? new Date(d).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—";

  return (
    <div className="p-4 md:p-6 space-y-8">
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-cyan-400" />
        <h3 className="text-lg font-semibold text-white">Quản trị tài khoản</h3>
      </div>

      {formError && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-sm text-red-400">
          {formError}
        </div>
      )}

      {/* ─── (A) End-user accounts ─── */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-white">Tài khoản người dùng</h4>
            <p className="text-xs text-slate-400">
              Người dùng tự đăng ký công khai tại /register (không cần xác thực email — đăng ký
              là dùng được ngay). Ở đây bạn bật/tắt, đặt lại mật khẩu hoặc xóa tài khoản.
            </p>
          </div>
          <a
            href="/register"
            className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
          >
            Trang đăng ký công khai →
          </a>
        </div>

        <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              value={newUser.username}
              onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
              placeholder="username"
              className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[140px]"
            />
            <input
              value={newUser.displayName}
              onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })}
              placeholder="Tên hiển thị (tùy chọn)"
              className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[140px]"
            />
            <input
              type="password"
              value={newUser.password}
              onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
              placeholder="Mật khẩu (≥8 ký tự)"
              className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[160px]"
            />
            <Button
              size="sm"
              onClick={() => createUserMutation.mutate()}
              loading={createUserMutation.isPending}
            >
              <Plus className="h-4 w-4 mr-1" />
              Thêm user
            </Button>
          </div>

          {usersLoading ? (
            <div className="py-8 text-center">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
            </div>
          ) : !users || users.length === 0 ? (
            <div className="py-8 text-center text-slate-500 text-sm">
              Chưa có tài khoản người dùng nào.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-slate-700">
                    <th className="text-left text-xs font-medium text-slate-500 uppercase py-2 px-3">Username</th>
                    <th className="text-left text-xs font-medium text-slate-500 uppercase py-2 px-3">Tên hiển thị</th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Trạng thái</th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Đăng nhập cuối</th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Tạo lúc</th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id} className="border-b border-slate-800/50">
                      <td className="py-2.5 px-3 font-medium text-white">{u.username}</td>
                      <td className="py-2.5 px-3 text-slate-400 text-sm">{u.displayName || "—"}</td>
                      <td className="py-2.5 px-3 text-center">
                        <Badge variant={u.isActive ? "success" : "danger"}>
                          {u.isActive ? "Active" : "Locked"}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-center text-xs text-slate-400">{fmtDate(u.lastLoginAt)}</td>
                      <td className="py-2.5 px-3 text-center text-xs text-slate-400">{fmtDate(u.createdAt)}</td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            title={u.isActive ? "Khóa đăng nhập" : "Mở khóa"}
                            loading={toggleUserMutation.isPending}
                            onClick={() =>
                              toggleUserMutation.mutate({ id: u.id, isActive: !u.isActive })
                            }
                          >
                            {u.isActive ? (
                              <ToggleRight className="h-4 w-4 text-green-400" />
                            ) : (
                              <ToggleLeft className="h-4 w-4 text-slate-400" />
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            title="Đặt lại mật khẩu"
                            onClick={() => {
                              const pw = prompt(`Mật khẩu mới cho "${u.username}" (≥8 ký tự):`);
                              if (pw === null) return;
                              if (pw.length < 8) {
                                alert("Mật khẩu tối thiểu 8 ký tự.");
                                return;
                              }
                              resetUserPasswordMutation.mutate({ id: u.id, password: pw });
                            }}
                          >
                            <Edit2 className="h-4 w-4 text-cyan-400" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            title="Xóa tài khoản"
                            loading={deleteUserMutation.isPending}
                            onClick={() => {
                              if (confirm(`Xóa vĩnh viễn tài khoản "${u.username}"?`)) {
                                deleteUserMutation.mutate(u.id);
                              }
                            }}
                          >
                            <Trash2 className="h-4 w-4 text-red-400" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* ─── (B) Admin accounts — superadmin only ─── */}
      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-white">Tài khoản admin</h4>
          <p className="text-xs text-slate-400">
            Chỉ superadmin mới xem và quản lý được danh sách này (phân quyền: superadmin / admin).
            Hệ thống luôn giữ ít nhất một superadmin đang hoạt động — không thể tự khóa chính mình.
          </p>
        </div>

        {adminsForbidden ? (
          <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-6 text-center text-sm text-slate-400">
            <LockKeyhole className="h-5 w-5 mx-auto mb-2 text-slate-500" />
            Tài khoản của bạn không có quyền superadmin — không thể quản lý tài khoản admin.
          </div>
        ) : (
          <>
            <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap gap-2">
                <input
                  value={newAdmin.username}
                  onChange={(e) => setNewAdmin({ ...newAdmin, username: e.target.value })}
                  placeholder="username"
                  className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[140px]"
                />
                <input
                  value={newAdmin.displayName}
                  onChange={(e) => setNewAdmin({ ...newAdmin, displayName: e.target.value })}
                  placeholder="Tên hiển thị (tùy chọn)"
                  className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[140px]"
                />
                <input
                  type="password"
                  value={newAdmin.password}
                  onChange={(e) => setNewAdmin({ ...newAdmin, password: e.target.value })}
                  placeholder="Mật khẩu (≥8 ký tự)"
                  className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-white flex-1 min-w-[160px]"
                />
                <Button
                  size="sm"
                  onClick={() => createAdminMutation.mutate()}
                  loading={createAdminMutation.isPending}
                >
                  <Plus className="h-4 w-4 mr-1" />
                  Thêm admin
                </Button>
              </div>

              {adminsLoading ? (
                <div className="py-8 text-center">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !admins || admins.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-sm">
                  Không tải được danh sách admin.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px]">
                    <thead>
                      <tr className="border-b border-slate-700">
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-2 px-3">Username</th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-2 px-3">Tên hiển thị</th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Vai trò</th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Trạng thái</th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Đăng nhập cuối</th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-2 px-3">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {admins.map((a) => (
                        <tr key={a.id} className="border-b border-slate-800/50">
                          <td className="py-2.5 px-3 font-medium text-white">{a.username}</td>
                          <td className="py-2.5 px-3 text-slate-400 text-sm">{a.displayName || "—"}</td>
                          <td className="py-2.5 px-3 text-center">
                            <Badge variant={a.role === "superadmin" ? "warning" : "default"}>
                              {a.role === "superadmin" ? "Superadmin" : "Admin"}
                            </Badge>
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <Badge variant={a.isActive ? "success" : "danger"}>
                              {a.isActive ? "Active" : "Locked"}
                            </Badge>
                          </td>
                          <td className="py-2.5 px-3 text-center text-xs text-slate-400">{fmtDate(a.lastLoginAt)}</td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                title={a.role === "superadmin" ? "Hạ xuống admin" : "Nâng lên superadmin"}
                                loading={setAdminRoleMutation.isPending}
                                onClick={() =>
                                  setAdminRoleMutation.mutate({
                                    id: a.id,
                                    role: a.role === "superadmin" ? "admin" : "superadmin",
                                  })
                                }
                              >
                                <ShieldCheck className="h-4 w-4 text-amber-400" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title={a.isActive ? "Khóa đăng nhập" : "Mở khóa"}
                                loading={toggleAdminMutation.isPending}
                                onClick={() =>
                                  toggleAdminMutation.mutate({ id: a.id, isActive: !a.isActive })
                                }
                              >
                                {a.isActive ? (
                                  <ToggleRight className="h-4 w-4 text-green-400" />
                                ) : (
                                  <ToggleLeft className="h-4 w-4 text-slate-400" />
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Đặt lại mật khẩu"
                                onClick={() => {
                                  const pw = prompt(`Mật khẩu mới cho "${a.username}" (≥8 ký tự):`);
                                  if (pw === null) return;
                                  if (pw.length < 8) {
                                    alert("Mật khẩu tối thiểu 8 ký tự.");
                                    return;
                                  }
                                  resetAdminPasswordMutation.mutate({ id: a.id, password: pw });
                                }}
                              >
                                <Edit2 className="h-4 w-4 text-cyan-400" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Xóa tài khoản"
                                loading={deleteAdminMutation.isPending}
                                onClick={() => {
                                  if (confirm(`Xóa vĩnh viễn tài khoản admin "${a.username}"?`)) {
                                    deleteAdminMutation.mutate(a.id);
                                  }
                                }}
                              >
                                <Trash2 className="h-4 w-4 text-red-400" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function RuleModal({
  isOpen,
  mode,
  data,
  onClose,
  onCreate,
  onUpdate,
}: {
  isOpen: boolean;
  mode: "add" | "edit";
  data?: RecommendationRule;
  onClose: () => void;
  onCreate: (data: any) => Promise<void>;
  onUpdate: (id: number, data: any) => Promise<void>;
}) {
  const editingRule = mode === "edit" ? data : null;
  const [priority, setPriority] = useState(editingRule?.priority ?? 50);
  const [signal, setSignal] = useState(editingRule?.signal ?? 'OBSERVE');
  const [logicOperator, setLogicOperator] = useState(editingRule?.logicOperator ?? 'AND');
  const [conditions, setConditions] = useState<RuleCondition[]>(editingRule?.conditions ?? [{ field: 'health', operator: '>=', value: 50 }]);
  const [reasonTemplate, setReasonTemplate] = useState(editingRule?.reasonTemplate ?? '');
  const [error, setError] = useState<string | null>(null);

  const addCondition = () => {
    setConditions([...conditions, { field: 'health', operator: '>=', value: 50 }]);
  };

  const removeCondition = (index: number) => {
    setConditions(conditions.filter((_, i) => i !== index));
  };

  const updateCondition = (index: number, field: keyof RuleCondition, value: any) => {
    const updated = [...conditions];
    updated[index] = { ...updated[index], [field]: value };
    setConditions(updated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      const ruleData = { priority, signal, logicOperator, conditions, reasonTemplate };
      if (mode === "add") {
        await onCreate(ruleData);
      } else if (editingRule) {
        await onUpdate(editingRule.id, ruleData);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="w-full max-w-lg bg-slate-900 border border-slate-800 max-h-[90vh] overflow-y-auto">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>
              {mode === "add" ? "Add Recommendation Rule" : "Edit Recommendation Rule"}
            </CardTitle>
            <Button variant="ghost" size="sm" onClick={onClose} className="h-8 w-8 p-0">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-900/20 border border-red-800 text-red-400 px-3 py-2 rounded text-sm">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm text-gray-400 mb-1">Priority</label>
              <input
                type="number"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm"
                min="1"
              />
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Signal</label>
              <select
                value={signal}
                onChange={(e) => setSignal(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm"
              >
                <option value="STRONG_WATCH">STRONG_WATCH</option>
                <option value="WATCH">WATCH</option>
                <option value="OBSERVE">OBSERVE</option>
                <option value="CAUTION">CAUTION</option>
                <option value="WEAK">WEAK</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Logic Operator</label>
              <div className="flex gap-4">
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="radio"
                    checked={logicOperator === 'AND'}
                    onChange={() => setLogicOperator('AND')}
                  />
                  AND
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="radio"
                    checked={logicOperator === 'OR'}
                    onChange={() => setLogicOperator('OR')}
                  />
                  OR
                </label>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="block text-sm text-gray-400">Conditions</label>
                <Button type="button" variant="ghost" size="sm" onClick={addCondition}>
                  <Plus className="h-4 w-4 mr-1" />
                  Add
                </Button>
              </div>
              <div className="space-y-2">
                {conditions.map((cond, idx) => (
                  <div key={idx} className="flex gap-2">
                    <select
                      value={cond.field}
                      onChange={(e) => updateCondition(idx, 'field', e.target.value)}
                      className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-white text-sm"
                    >
                      <option value="health">health</option>
                      <option value="trend">trend</option>
                      <option value="derivative">derivative</option>
                      <option value="volume">volume</option>
                      <option value="momentum">momentum</option>
                      <option value="confidence">confidence</option>
                    </select>
                    <select
                      value={cond.operator}
                      onChange={(e) => updateCondition(idx, 'operator', e.target.value)}
                      className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-white text-sm"
                    >
                      <option value=">=">{">="}</option>
                      <option value=">">{">"}</option>
                      <option value="<">{"<"}</option>
                      <option value="<=">{"<="}</option>
                      <option value="==">{"=="}</option>
                      <option value="!=">{"!="}</option>
                    </select>
                    <input
                      type="number"
                      value={cond.value}
                      onChange={(e) => updateCondition(idx, 'value', Number(e.target.value))}
                      className="w-20 bg-slate-800 border border-slate-700 rounded px-2 py-1 text-white text-sm"
                      min="0"
                      max="100"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeCondition(idx)}
                      className="text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Reason Template</label>
              <textarea
                value={reasonTemplate}
                onChange={(e) => setReasonTemplate(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm"
                rows={2}
                placeholder="Strong health ({health}) with solid trend ({trend})"
              />
              <p className="text-xs text-gray-500 mt-1">
                Available: {'{health}'}, {'{trend}'}, {'{derivative}'}, {'{volume}'}, {'{momentum}'}, {'{confidence}'}
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={mode === "add" ? false : false}>
                {mode === "add" ? "Create Rule" : "Update Rule"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function RuleVersionModal({
  isOpen,
  onClose,
  onCreate,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (data: any) => Promise<void>;
}) {
  const [healthTrend, setHealthTrend] = useState(0.35);
  const [healthDerivative, setHealthDerivative] = useState(0.35);
  const [healthVolume, setHealthVolume] = useState(0.20);
  const [healthMomentum, setHealthMomentum] = useState(0.10);
  const [confBinanceSpot, setConfBinanceSpot] = useState(0.30);
  const [confBinanceFutures, setConfBinanceFutures] = useState(0.40);
  const [confCoingecko, setConfCoingecko] = useState(0.30);
  const [strongWatch, setStrongWatch] = useState(90);
  const [watch, setWatch] = useState(80);
  const [observe, setObserve] = useState(65);
  const [description, setDescription] = useState("");
  const [activateImmediately, setActivateImmediately] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const healthSum = healthTrend + healthDerivative + healthVolume + healthMomentum;
  const confSum = confBinanceSpot + confBinanceFutures + confCoingecko;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      await onCreate({
        healthWeights: {
          trend: healthTrend,
          derivative: healthDerivative,
          volume: healthVolume,
          momentum: healthMomentum,
        },
        confidenceWeights: {
          binance_spot: confBinanceSpot,
          binance_futures: confBinanceFutures,
          coingecko: confCoingecko,
        },
        recommendationThresholds: {
          strong_watch: strongWatch,
          watch: watch,
          observe: observe,
        },
        description: description || undefined,
        activateImmediately,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="w-full max-w-lg bg-slate-900 border border-slate-800 max-h-[90vh] overflow-y-auto">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>New Rule Version</CardTitle>
            <Button variant="ghost" size="sm" onClick={onClose} className="h-8 w-8 p-0">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-900/20 border border-red-800 text-red-400 px-3 py-2 rounded text-sm">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm text-gray-400 mb-1">Description</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm"
                placeholder="e.g., Adjusted volume weight for high-volatility markets"
              />
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-2">Health Weights (must sum to 1.0)</label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Trend</label>
                  <input type="number" step="0.01" min="0" max="1" value={healthTrend} onChange={(e) => setHealthTrend(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Derivative</label>
                  <input type="number" step="0.01" min="0" max="1" value={healthDerivative} onChange={(e) => setHealthDerivative(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Volume</label>
                  <input type="number" step="0.01" min="0" max="1" value={healthVolume} onChange={(e) => setHealthVolume(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Momentum</label>
                  <input type="number" step="0.01" min="0" max="1" value={healthMomentum} onChange={(e) => setHealthMomentum(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
              </div>
              <p className={`text-xs mt-1 ${Math.abs(healthSum - 1.0) <= 0.01 ? "text-green-400" : "text-red-400"}`}>
                Sum: {healthSum.toFixed(2)} {Math.abs(healthSum - 1.0) <= 0.01 ? "(valid)" : "(must be 1.0)"}
              </p>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-2">Confidence Weights (must sum to 1.0)</label>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Binance Spot</label>
                  <input type="number" step="0.01" min="0" max="1" value={confBinanceSpot} onChange={(e) => setConfBinanceSpot(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Binance Futures</label>
                  <input type="number" step="0.01" min="0" max="1" value={confBinanceFutures} onChange={(e) => setConfBinanceFutures(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">CoinGecko</label>
                  <input type="number" step="0.01" min="0" max="1" value={confCoingecko} onChange={(e) => setConfCoingecko(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
              </div>
              <p className={`text-xs mt-1 ${Math.abs(confSum - 1.0) <= 0.01 ? "text-green-400" : "text-red-400"}`}>
                Sum: {confSum.toFixed(2)} {Math.abs(confSum - 1.0) <= 0.01 ? "(valid)" : "(must be 1.0)"}
              </p>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-2">Recommendation Thresholds</label>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Strong Watch</label>
                  <input type="number" step="1" min="0" max="100" value={strongWatch} onChange={(e) => setStrongWatch(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Watch</label>
                  <input type="number" step="1" min="0" max="100" value={watch} onChange={(e) => setWatch(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Observe</label>
                  <input type="number" step="1" min="0" max="100" value={observe} onChange={(e) => setObserve(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="activateImmediately"
                checked={activateImmediately}
                onChange={(e) => setActivateImmediately(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-cyan-600 focus:ring-cyan-500"
              />
              <label htmlFor="activateImmediately" className="text-sm text-gray-300">
                Activate immediately
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={false}>
                Save
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function EventModal({
  isOpen,
  mode,
  data,
  onClose,
  onCreate,
  onUpdate,
}: {
  isOpen: boolean;
  mode: "add" | "edit";
  data?: any;
  onClose: () => void;
  onCreate: (data: any) => Promise<void>;
  onUpdate: (id: number, data: any) => Promise<void>;
}) {
  const editingEvent = mode === "edit" ? data : null;
  const [eventType, setEventType] = useState(editingEvent?.eventType ?? 'TOKEN_UNLOCK');
  const [eventDate, setEventDate] = useState(editingEvent?.eventDate ?? '');
  const [riskLevel, setRiskLevel] = useState(editingEvent?.riskLevel ?? 'MEDIUM');
  const [riskScore, setRiskScore] = useState(editingEvent?.riskScore ?? 50);
  const [title, setTitle] = useState(editingEvent?.title ?? '');
  const [description, setDescription] = useState(editingEvent?.description ?? '');
  const [coinId, setCoinId] = useState(editingEvent?.coinId ?? '');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      const eventData = {
        eventType,
        eventDate,
        riskLevel,
        riskScore: Number(riskScore),
        title,
        description: description || null,
        coinId: coinId ? Number(coinId) : null,
      };
      if (mode === "add") {
        await onCreate(eventData);
      } else if (editingEvent) {
        await onUpdate(editingEvent.id, eventData);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="w-full max-w-lg bg-slate-900 border border-slate-800 max-h-[90vh] overflow-y-auto">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>{mode === "add" ? "Add Event Risk" : "Edit Event Risk"}</CardTitle>
            <Button variant="ghost" size="sm" onClick={onClose} className="h-8 w-8 p-0">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-900/20 border border-red-800 text-red-400 px-3 py-2 rounded text-sm">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm text-gray-400 mb-1">Event Type</label>
              <select value={eventType} onChange={(e) => setEventType(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm">
                <option value="TOKEN_UNLOCK">Token Unlock</option>
                <option value="PROTOCOL_UPGRADE">Protocol Upgrade</option>
                <option value="REGULATORY_NEWS">Regulatory News</option>
                <option value="HACK_EXPLOIT">Hack/Exploit</option>
                <option value="TEAM_CHANGE">Team Change</option>
                <option value="PARTNERSHIP">Partnership</option>
                <option value="LISTING">Listing</option>
                <option value="VESTING_END">Vesting End</option>
                <option value="AUDIT_ISSUE">Audit Issue</option>
                <option value="LIQUIDITY_CRISIS">Liquidity Crisis</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Event Date</label>
              <input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" required />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-gray-400 mb-1">Risk Level</label>
                <select value={riskLevel} onChange={(e) => setRiskLevel(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm">
                  <option value="LOW">LOW</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HIGH">HIGH</option>
                  <option value="CRITICAL">CRITICAL</option>
                </select>
              </div>
              <div>
                <label className="block text-sm text-gray-400 mb-1">Risk Score (0-100)</label>
                <input type="number" value={riskScore} onChange={(e) => setRiskScore(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" min="0" max="100" />
              </div>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Title</label>
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" required />
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Description</label>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" rows={2} />
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Coin ID (optional)</label>
              <input type="number" value={coinId} onChange={(e) => setCoinId(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" placeholder="Leave empty for narrative-level event" />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={false}>
                {mode === "add" ? "Create Event" : "Update Event"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function AlertRuleModal({
  isOpen,
  mode,
  data,
  onClose,
  onCreate,
  onUpdate,
}: {
  isOpen: boolean;
  mode: "add" | "edit";
  data?: any;
  onClose: () => void;
  onCreate: (data: any) => Promise<void>;
  onUpdate: (id: number, data: any) => Promise<void>;
}) {
  const editingRule = mode === "edit" ? data : null;
  const [name, setName] = useState(editingRule?.name ?? '');
  const [scope, setScope] = useState(editingRule?.scope ?? 'global');
  const [triggerType, setTriggerType] = useState(editingRule?.triggerType ?? 'health_below');
  const [triggerValue, setTriggerValue] = useState(editingRule?.triggerValue ?? 50);
  const [isActive, setIsActive] = useState(editingRule?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      const ruleData = { name, scope, triggerType, triggerValue: Number(triggerValue), isActive };
      if (mode === "add") {
        await onCreate(ruleData);
      } else if (editingRule) {
        await onUpdate(editingRule.id, ruleData);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="w-full max-w-lg bg-slate-900 border border-slate-800 max-h-[90vh] overflow-y-auto">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>{mode === "add" ? "Add Alert Rule" : "Edit Alert Rule"}</CardTitle>
            <Button variant="ghost" size="sm" onClick={onClose} className="h-8 w-8 p-0">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-900/20 border border-red-800 text-red-400 px-3 py-2 rounded text-sm">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm text-gray-400 mb-1">Rule Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Scope</label>
              <select value={scope} onChange={(e) => setScope(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm">
                <option value="global">Global</option>
                <option value="coin">Coin</option>
                <option value="narrative">Narrative</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Trigger Type</label>
              <select value={triggerType} onChange={(e) => setTriggerType(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm">
                <option value="health_below">Health Score Below</option>
                <option value="health_above">Health Score Above</option>
                <option value="trend_below">Trend Score Below</option>
                <option value="derivative_below">Derivative Score Below</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-1">Trigger Value</label>
              <input type="number" value={triggerValue} onChange={(e) => setTriggerValue(Number(e.target.value))} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm" min="0" max="100" />
            </div>

            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="alertIsActive"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-cyan-600 focus:ring-cyan-500"
              />
              <label htmlFor="alertIsActive" className="text-sm text-gray-300">
                Active
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={false}>
                {mode === "add" ? "Create Rule" : "Update Rule"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminPage() {
  const [activeTab, setActiveTab] = useState<TabType>("narratives");
  const [narrativeModal, setNarrativeModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: AdminNarrative }>({ isOpen: false, mode: "add" });
  const [coinModal, setCoinModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: AdminCoin }>({ isOpen: false, mode: "add" });
  const [ruleModal, setRuleModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: RecommendationRule }>({ isOpen: false, mode: "add" });
  const [ruleVersionModal, setRuleVersionModal] = useState<{ isOpen: boolean }>({ isOpen: false });
  const [eventModal, setEventModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: any }>({ isOpen: false, mode: "add" });
  const [alertRuleModal, setAlertRuleModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: any }>({ isOpen: false, mode: "add" });
  const [selectedNarrativeFilter, setSelectedNarrativeFilter] = useState<string>("all");
  const [coinSearchQuery, setCoinSearchQuery] = useState<string>("");
  const [globalSearchQuery, setGlobalSearchQuery] = useState<string>("");
  const [selectedCoinIds, setSelectedCoinIds] = useState<number[]>([]);
  const [selectedNarrativeIds, setSelectedNarrativeIds] = useState<number[]>([]);
  const [selectedEventIds, setSelectedEventIds] = useState<number[]>([]);
  const [selectedAlertRuleIds, setSelectedAlertRuleIds] = useState<number[]>([]);
  const [auditEntityType, setAuditEntityType] = useState<string>("");
  const [auditAction, setAuditAction] = useState<string>("");
  const [auditQuery, setAuditQuery] = useState<string>("");
  const [schedulerEnabled, setSchedulerEnabled] = useState(true);
  const [schedulerMode, setSchedulerMode] = useState("daily");
  const [schedulerHour, setSchedulerHour] = useState(7);
  const [schedulerInterval, setSchedulerInterval] = useState(4);
  const [schedulerSaved, setSchedulerSaved] = useState(false);
  const [editingConfigId, setEditingConfigId] = useState<number | null>(null);
  const [editingConfigValue, setEditingConfigValue] = useState<string>("");
  const [saveConfigError, setSaveConfigError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { data: narratives, isLoading: narrativesLoading } = useQuery({
    queryKey: ["admin", "narratives"],
    queryFn: fetchNarratives,
    enabled: activeTab === "narratives" || activeTab === "coins",
  });

  const [coinPage, setCoinPage] = useState(0);
  const coinPageSize = 50;
  const { data: coinsResult, isLoading: coinsLoading } = useQuery({
    queryKey: ["admin", "coins", coinPage, selectedNarrativeFilter, globalSearchQuery, coinSearchQuery],
    queryFn: () =>
      fetchCoins({
        limit: coinPageSize,
        offset: coinPage * coinPageSize,
        q: (globalSearchQuery || coinSearchQuery).trim() || undefined,
        narrative: selectedNarrativeFilter,
      }),
    enabled: activeTab === "coins",
  });
  const coins = coinsResult?.items;
  const coinsTotal = coinsResult?.total ?? 0;

  // Server-side filtering/pagination is used; keep filteredCoins alias for UI.
  const filteredCoins = coins || [];

  const { data: configs, isLoading: configsLoading } = useQuery({
    queryKey: ["admin", "configs"],
    queryFn: fetchConfigs,
    enabled: activeTab === "config",
  });

  const { data: logs, isLoading: logsLoading } = useQuery({
    queryKey: ["admin", "logs"],
    queryFn: fetchLogs,
    enabled: activeTab === "logs",
  });

  const { data: ruleVersions, isLoading: ruleVersionsLoading, refetch: refetchRuleVersions } = useQuery({
    queryKey: ["admin", "rule-versions"],
    queryFn: fetchRuleVersions,
    enabled: activeTab === "rule-engine",
  });

  // ADMIN-PANEL-REORG: rules theo version đang chọn trong Rule Engine panel.
  const [ruleEngineVersionId, setRuleEngineVersionId] = useState<number | null>(null);
  // ADMIN-PANEL-REORG: bộ lọc tab Events (risk level / event type / trạng thái).
  const [eventRiskFilter, setEventRiskFilter] = useState<string>("all");
  const [eventTypeFilter, setEventTypeFilter] = useState<string>("all");
  const [eventStatusFilter, setEventStatusFilter] = useState<"all" | "active" | "expired">("active");
  const { data: rules, isLoading: rulesLoading, refetch: refetchRules } = useQuery({
    queryKey: ["admin", "rules", ruleEngineVersionId ?? "active"],
    queryFn: () => fetchRulesForVersion(ruleEngineVersionId),
    enabled: activeTab === "rule-engine",
  });

  const createRuleMutation = useMutation({
    mutationFn: createRecommendationRule,
    onSuccess: () => {
      refetchRules();
      setRuleModal({ isOpen: false, mode: "add" });
    },
  });

  const updateRuleMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => updateRecommendationRule(id, data),
    onSuccess: () => {
      refetchRules();
      setRuleModal({ isOpen: false, mode: "add" });
    },
  });

  const deactivateRuleMutation = useMutation({
    mutationFn: deactivateRecommendationRule,
    onSuccess: () => {
      refetchRules();
    },
  });

  const [eventPage, setEventPage] = useState(0);
  const eventPageSize = 50;
  const { data: eventsResult, isLoading: eventsLoading, refetch: refetchEvents } = useQuery({
    queryKey: ["admin", "events", eventPage, eventStatusFilter, globalSearchQuery],
    queryFn: () =>
      fetchEvents({
        status: eventStatusFilter === "all" ? "all" : eventStatusFilter,
        q: globalSearchQuery.trim() || undefined,
        limit: eventPageSize,
        offset: eventPage * eventPageSize,
      }),
    enabled: activeTab === "events",
  });
  const events = eventsResult?.items;
  const eventsTotal = eventsResult?.total ?? 0;

  const { data: alertRulesData, isLoading: alertRulesLoading, refetch: refetchAlertRules } = useQuery({
    queryKey: ["admin", "alert-rules"],
    queryFn: fetchAlertRules,
    enabled: activeTab === "alerts",
  });

  const { data: alertHistoryData, isLoading: alertHistoryLoading, refetch: refetchAlertHistory } = useQuery({
    queryKey: ["admin", "alert-history"],
    queryFn: fetchAlertHistory,
    enabled: activeTab === "alerts",
  });

  const globalQuery = globalSearchQuery.trim().toLowerCase();
  const filteredAlertHistory = (alertHistoryData ?? []).filter((alert: any) => {
    if (!globalQuery) return true;
    return [
      alert.ruleName,
      alert.triggerType,
      alert.triggerDetail?.coinSymbol,
      alert.acknowledgedBy,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(globalQuery);
  });

  const { data: ruleEffectiveness, isLoading: ruleEffectivenessLoading } = useQuery({
    queryKey: ["admin", "analytics", "rule-effectiveness"],
    queryFn: fetchRuleEffectiveness,
    enabled: activeTab === "analytics",
  });

  const { data: narrativePerformance, isLoading: narrativePerformanceLoading } = useQuery({
    queryKey: ["admin", "analytics", "narrative-performance"],
    queryFn: fetchNarrativePerformance,
    enabled: activeTab === "analytics",
  });

  const createEventMutation = useMutation({
    mutationFn: createEvent,
    onSuccess: () => {
      refetchEvents();
      setEventModal({ isOpen: false, mode: "add" });
    },
  });

  const updateEventMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => updateEvent(id, data),
    onSuccess: () => {
      refetchEvents();
      setEventModal({ isOpen: false, mode: "add" });
    },
  });

  const deactivateEventMutation = useMutation({
    mutationFn: deactivateEvent,
    onSuccess: () => {
      refetchEvents();
    },
  });

  const createAlertRuleMutation = useMutation({
    mutationFn: createAlertRule,
    onSuccess: () => {
      refetchAlertRules();
      setAlertRuleModal({ isOpen: false, mode: "add" });
    },
  });

  const updateAlertRuleMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => updateAlertRule(id, data),
    onSuccess: () => {
      refetchAlertRules();
      setAlertRuleModal({ isOpen: false, mode: "add" });
    },
  });

  const deleteAlertRuleMutation = useMutation({
    mutationFn: deleteAlertRule,
    onSuccess: () => {
      refetchAlertRules();
    },
  });

  const acknowledgeAlertMutation = useMutation({
    mutationFn: ({ historyId, acknowledgedBy }: { historyId: number; acknowledgedBy: string }) =>
      acknowledgeAlert(historyId, acknowledgedBy),
    onSuccess: () => {
      refetchAlertHistory();
    },
  });

  const resetFlaggedAlertsMutation = useMutation({
    mutationFn: () => resetFlaggedAlerts("admin"),
    onSuccess: () => {
      refetchAlertHistory();
      queryClient.invalidateQueries({ queryKey: ["admin", "alerts", "history"] });
    },
  });

  // ALERT-01: manual evaluation of all active alert rules.
  const evaluateAlertsMutation = useMutation({
    mutationFn: () => evaluateAlerts(),
    onSuccess: () => {
      refetchAlertHistory();
      refetchAlertRules();
    },
  });

  // ALERT-05: rule version dry-run.
  const dryRunMutation = useMutation({
    mutationFn: dryRunRuleVersion,
    onSuccess: () => {},
  });

  // ALERT-06: token unlock sync.
  const syncUnlocksMutation = useMutation({
    mutationFn: syncTokenUnlocks,
    onSuccess: () => {
      refetchEvents();
    },
  });

  const seedMutation = useMutation({
    mutationFn: seedData,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  const activateRuleVersionMutation = useMutation({
    mutationFn: activateRuleVersion,
    onSuccess: () => {
      refetchRuleVersions();
    },
  });

  const createRuleVersionMutation = useMutation({
    mutationFn: createRuleVersion,
    onSuccess: () => {
      refetchRuleVersions();
      setRuleVersionModal({ isOpen: false });
    },
  });



  const refreshMutation = useMutation({
    mutationFn: refreshData,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "logs"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  // Narrative mutations
  const createNarrativeMutation = useMutation({
    mutationFn: createNarrative,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
      setNarrativeModal({ isOpen: false, mode: "add" });
    },
  });

  const updateNarrativeMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => updateNarrative(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
      setNarrativeModal({ isOpen: false, mode: "add" });
    },
  });

  const deleteNarrativeMutation = useMutation({
    mutationFn: deleteNarrative,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const restoreNarrativeMutation = useMutation({
    mutationFn: restoreNarrative,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  // Coin mutations
  const createCoinMutation = useMutation({
    mutationFn: createCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      setCoinModal({ isOpen: false, mode: "add" });
    },
  });

  const updateCoinMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => updateCoin(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      setCoinModal({ isOpen: false, mode: "add" });
    },
  });

  const deleteCoinMutation = useMutation({
    mutationFn: deleteCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const restoreCoinMutation = useMutation({
    mutationFn: restoreCoin,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const bulkDeleteCoinsMutation = useMutation({
    mutationFn: bulkDeleteCoins,
    onSuccess: () => {
      setSelectedCoinIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "coins"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const bulkDeleteNarrativesMutation = useMutation({
    mutationFn: bulkDeleteNarratives,
    onSuccess: () => {
      setSelectedNarrativeIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const bulkDeleteEventsMutation = useMutation({
    mutationFn: bulkDeleteEvents,
    onSuccess: () => {
      setSelectedEventIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const bulkDeleteAlertsMutation = useMutation({
    mutationFn: bulkDeleteAlerts,
    onSuccess: () => {
      setSelectedAlertRuleIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "alerts"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const restoreEventMutation = useMutation({
    mutationFn: restoreEvent,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
    },
  });

  const { data: auditLogData, isLoading: auditLogLoading } = useQuery({
    queryKey: ["admin", "audit-log", auditEntityType, auditAction, auditQuery],
    queryFn: () => fetchAuditLog({ entityType: auditEntityType || undefined, action: auditAction || undefined, q: auditQuery || undefined }),
    enabled: activeTab === "audit",
  });

  const autoFetchMutation = useMutation({
    mutationFn: autoFetchCoin,
    onSuccess: (data) => {
      // Pre-fill the form with auto-fetched data
      setCoinModal({
        isOpen: true,
        mode: "add",
        data: {
          id: 0,
          symbol: data.symbol,
          name: data.name,
          binanceSpotSymbol: data.binanceSpotSymbol,
          binanceFuturesSymbol: data.binanceFuturesSymbol,
          coingeckoId: data.coingeckoId,
          hasFutures: data.hasFutures,
          isActive: true,
          narratives: [],
          createdAt: new Date().toISOString(),
        },
      });
    },
  });

  const refreshNarrativeMutation = useMutation({
    mutationFn: refreshNarrativeData,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "logs"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  const schedulerConfigMutation = useMutation({
    mutationFn: updateSchedulerConfig,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "configs"] });
      setSchedulerSaved(true);
      setTimeout(() => setSchedulerSaved(false), 2000);
    },
  });

  const saveConfigMutation = useMutation({
    mutationFn: ({ configType, configKey, configValue, description }: { configType: string; configKey: string; configValue: any; description?: string }) =>
      saveConfig(configType, configKey, configValue, description),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "configs"] });
      setEditingConfigId(null);
      setSaveConfigError(null);
    },
  });

  const handleSaveScheduler = () => {
    schedulerConfigMutation.mutate({
      enabled: schedulerEnabled,
      hour: schedulerMode === "daily" ? schedulerHour : undefined,
      intervalHours: schedulerMode === "interval" ? schedulerInterval : 0,
    });
  };

  const router = useRouter();
  const logoutMutation = useMutation({
    mutationFn: async () => {
      await fetch("/api/auth/logout", { method: "POST" });
    },
    onSuccess: () => {
      router.push("/admin/login");
      router.refresh();
    },
  });

  const tabs: { id: TabType; label: string; icon: typeof Settings }[] = [
    { id: "auth", label: "Auth", icon: LockKeyhole },
    { id: "accounts", label: "Accounts", icon: Users },
    { id: "narratives", label: "Narratives", icon: Layers },
    { id: "coins", label: "Coins", icon: Coins },
    { id: "events", label: "Events", icon: AlertCircle },
    { id: "rule-engine", label: "Rule Engine", icon: GitBranch },
    { id: "alerts", label: "Alerts", icon: Bell },
    { id: "config", label: "Config", icon: Settings },
    { id: "radar-config", label: "Radar & Catalyst", icon: SlidersHorizontal },
    { id: "logs", label: "Logs", icon: ScrollText },
    { id: "llm", label: "LLM Health", icon: Activity },
    { id: "backtest", label: "Backtest", icon: BarChart3 },
    { id: "analytics", label: "Analytics", icon: BarChart3 },
    { id: "chat-report", label: "Chat Report", icon: MessageSquare },
    { id: "audit", label: "Audit Log", icon: ScrollText },
  ];

  const activeModule = ADMIN_MODULES.find((mod) =>
    mod.tabs.some((t) => t.id === activeTab)
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Settings className="h-6 w-6 text-slate-400" />
          <h1 className="text-xl font-bold text-white">Admin</h1>
        </div>
        <div className="flex flex-1 items-center justify-end gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={globalSearchQuery}
              onChange={(e) => setGlobalSearchQuery(e.target.value)}
              placeholder="Tìm kiếm trong tab hiện tại…"
              aria-label="Tìm kiếm trong tab hiện tại"
              className="w-full rounded-md border border-slate-700 bg-slate-900/70 py-1.5 pl-8 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            />
          </div>
          <Button
            variant="secondary"
            onClick={() => logoutMutation.mutate()}
            loading={logoutMutation.isPending}
            className="text-xs"
          >
            <LogOut className="h-3.5 w-3.5 mr-1" />
            Logout
          </Button>
        </div>
      </div>

      {/* Status messages — seed/refresh hiển thị scoped trong Data Operations (Config);
          riêng narrative refresh vẫn hiển thị toàn trang vì bấm từ tab Narratives. */}
      {refreshNarrativeMutation.isSuccess && (
        <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-4 flex items-center gap-3">
          <Check className="h-5 w-5 text-green-500" />
          <span className="text-green-400">
            {(refreshNarrativeMutation.data as { message: string; coinsProcessed: number; totalCoins: number }).message}
            {` (${(refreshNarrativeMutation.data as { coinsProcessed: number; totalCoins: number }).coinsProcessed}/${(refreshNarrativeMutation.data as { coinsProcessed: number; totalCoins: number }).totalCoins} coins)`}
          </span>
        </div>
      )}
      {refreshNarrativeMutation.isError && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4 flex items-center gap-3">
          <AlertCircle className="h-5 w-5 text-red-500" />
          <span className="text-red-400">
            {(refreshNarrativeMutation.error as Error)?.message}
          </span>
        </div>
      )}

      {/* Narrative Modal */}
      {narrativeModal.isOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-lg p-4 sm:p-6 w-full max-w-md border border-slate-800 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-white">
                {narrativeModal.mode === "add" ? "Add Narrative" : "Edit Narrative"}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setNarrativeModal({ isOpen: false, mode: "add" })}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                const data = {
                  name: formData.get("name") as string,
                  description: formData.get("description") as string,
                  isActive: narrativeModal.mode === "edit" ? formData.get("isActive") === "on" : true,
                };
                if (narrativeModal.mode === "add") {
                  createNarrativeMutation.mutate(data);
                } else {
                  updateNarrativeMutation.mutate({ id: narrativeModal.data!.id, data });
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Name</label>
                <input
                  name="name"
                  defaultValue={narrativeModal.data?.name}
                  required
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Description</label>
                <textarea
                  name="description"
                  defaultValue={narrativeModal.data?.description || ""}
                  rows={3}
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              {narrativeModal.mode === "edit" && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="isActive"
                    id="isActive"
                    defaultChecked={narrativeModal.data?.isActive}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                  />
                  <label htmlFor="isActive" className="text-sm text-slate-400">Active</label>
                </div>
              )}
              <div className="flex gap-3 justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setNarrativeModal({ isOpen: false, mode: "add" })}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  loading={createNarrativeMutation.isPending || updateNarrativeMutation.isPending}
                >
                  {narrativeModal.mode === "add" ? "Create" : "Update"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Coin Modal */}
      {coinModal.isOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-lg p-4 sm:p-6 w-full max-w-lg border border-slate-800 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-white">
                {coinModal.mode === "add" ? "Add Coin" : "Edit Coin"}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCoinModal({ isOpen: false, mode: "add" })}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                const narrativeIds = narratives
                  ?.filter(n => formData.get(`narrative_${n.id}`) === "on")
                  .map(n => n.id) || [];

                const data = {
                  symbol: formData.get("symbol") as string,
                  name: formData.get("name") as string,
                  binanceSpotSymbol: formData.get("binanceSpotSymbol") as string,
                  binanceFuturesSymbol: formData.get("binanceFuturesSymbol") as string,
                  coingeckoId: formData.get("coingeckoId") as string,
                  narrativeIds,
                  isActive: coinModal.mode === "edit" ? formData.get("isActive") === "on" : true,
                };
                if (coinModal.mode === "add") {
                  createCoinMutation.mutate(data);
                } else {
                  updateCoinMutation.mutate({ id: coinModal.data!.id, data });
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Symbol</label>
                <div className="flex gap-2">
                  <input
                    name="symbol"
                    defaultValue={coinModal.data?.symbol}
                    required
                    placeholder="e.g., BTC"
                    className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const symbolInput = document.querySelector('input[name="symbol"]') as HTMLInputElement;
                      if (symbolInput?.value) {
                        autoFetchMutation.mutate(symbolInput.value);
                      }
                    }}
                    loading={autoFetchMutation.isPending}
                  >
                    Auto Fetch
                  </Button>
                </div>
                <p className="text-xs text-slate-500 mt-1">Enter coin symbol without USDT (e.g., BTC)</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Name</label>
                <input
                  name="name"
                  defaultValue={coinModal.data?.name}
                  required
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              {/* Auto-fetch info */}
              {autoFetchMutation.isSuccess && coinModal.mode === "add" && (
                <div className="bg-slate-800/50 rounded-lg p-3 space-y-2">
                  <p className="text-xs font-medium text-slate-400">Auto-fetch Results:</p>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant={coinModal.data?.binanceSpotSymbol ? "success" : "neutral"} size="sm">
                      Spot: {coinModal.data?.binanceSpotSymbol || "Not found"}
                    </Badge>
                    <Badge variant={coinModal.data?.binanceFuturesSymbol ? "success" : "neutral"} size="sm">
                      Futures: {coinModal.data?.binanceFuturesSymbol || "Not found"}
                    </Badge>
                    <Badge variant={coinModal.data?.coingeckoId ? "success" : "neutral"} size="sm">
                      CoinGecko: {coinModal.data?.coingeckoId || "Not found"}
                    </Badge>
                  </div>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Binance Spot Symbol</label>
                <input
                  name="binanceSpotSymbol"
                  defaultValue={coinModal.data?.binanceSpotSymbol || ""}
                  placeholder="e.g., BTCUSDT"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Binance Futures Symbol</label>
                <input
                  name="binanceFuturesSymbol"
                  defaultValue={coinModal.data?.binanceFuturesSymbol || ""}
                  placeholder="e.g., BTCUSDT"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">CoinGecko ID</label>
                <input
                  name="coingeckoId"
                  defaultValue={coinModal.data?.coingeckoId || ""}
                  placeholder="e.g., bitcoin"
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-2">Narratives</label>
                <div className="space-y-2 max-h-32 overflow-y-auto">
                  {narratives?.map((n) => (
                    <label key={n.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name={`narrative_${n.id}`}
                        defaultChecked={coinModal.data?.narratives?.some(narr => narr === n.name)}
                        className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                      />
                      <span className="text-sm text-slate-300">{n.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              {coinModal.mode === "edit" && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="isActive"
                    id="coinIsActive"
                    defaultChecked={coinModal.data?.isActive}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                  />
                  <label htmlFor="coinIsActive" className="text-sm text-slate-400">Active</label>
                </div>
              )}
              <div className="flex gap-3 justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setCoinModal({ isOpen: false, mode: "add" })}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  loading={createCoinMutation.isPending || updateCoinMutation.isPending}
                >
                  {coinModal.mode === "add" ? "Create" : "Update"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dashboard summary — tổng quan hệ thống */}
      <DashboardSummary />

      {/* Module cards — chọn module trước, tab bar dưới chỉ hiện tab của module đó */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-3">
        {ADMIN_MODULES.map((mod) => {
          const ModIcon = mod.icon;
          const isModuleActive = mod.tabs.some((t) => t.id === activeTab);
          return (
            <button
              key={mod.id}
              onClick={() => setActiveTab(mod.tabs[0].id)}
              className={`text-left rounded-lg border p-3 md:p-4 transition-colors ${
                isModuleActive
                  ? "border-cyan-500 bg-cyan-500/10"
                  : "border-slate-800 bg-slate-900/50 hover:border-slate-600"
              }`}
            >
              <div className="flex items-center gap-2">
                <ModIcon
                  className={`h-4 w-4 md:h-5 md:w-5 flex-shrink-0 ${
                    isModuleActive ? "text-cyan-400" : "text-slate-400"
                  }`}
                />
                <span
                  className={`text-xs md:text-sm font-semibold ${
                    isModuleActive ? "text-white" : "text-slate-300"
                  }`}
                >
                  {mod.label}
                </span>
              </div>
              <p className="mt-1 text-[10px] md:text-xs text-slate-500">{mod.description}</p>
            </button>
          );
        })}
      </div>

      {/* Sub-tabs của module đang chọn */}
      <div className="flex gap-1 border-b border-slate-800 overflow-x-auto -mx-2 px-2">
        {tabs
          .filter((tab) => activeModule?.tabs.some((m) => m.id === tab.id))
          .map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-2.5 py-2.5 text-xs font-medium transition-colors border-b-2 -mb-px whitespace-nowrap flex-shrink-0 md:gap-2 md:px-4 md:py-3 md:text-sm ${
                  activeTab === tab.id
                    ? "border-cyan-500 text-white"
                    : "border-transparent text-slate-400 hover:text-white"
                }`}
              >
                <Icon className="h-4 w-4 flex-shrink-0" />
                {tab.label}
              </button>
            );
          })}
      </div>

      {/* Tab Content */}
      <Card>
        <CardContent className="p-0">
          {/* Narratives Tab */}
          {activeTab === "narratives" && (
            <div>
              <div className="p-4 border-b border-slate-800 flex justify-between items-center">
                <h3 className="text-lg font-semibold text-white">Narratives</h3>
                <Button
                  size="sm"
                  onClick={() => setNarrativeModal({ isOpen: true, mode: "add" })}
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Narrative
                </Button>
              </div>
              {narrativesLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !narratives || narratives.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No narratives found. Click &quot;Add Narrative&quot; to create one.
                </div>
              ) : (
                <div className="overflow-x-auto">
                <table className="w-full min-w-[640px]">
                  <thead>
                    <tr className="border-b border-slate-800">
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4 w-10">
                        <input
                          type="checkbox"
                          aria-label="Chọn tất cả narratives"
                          checked={Array.isArray(narratives) && narratives.length > 0 && selectedNarrativeIds.length === narratives.length}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedNarrativeIds((narratives || []).map((n) => n.id));
                            } else {
                              setSelectedNarrativeIds([]);
                            }
                          }}
                        />
                      </th>
                      <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6 whitespace-nowrap">
                        Name
                      </th>
                      <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Description
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Coins
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Status
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {narratives.map((n) => (
                      <tr key={n.id} className="border-b border-slate-800/50">
                        <td className="py-3 px-4 text-center">
                          <input
                            type="checkbox"
                            aria-label={`Chọn narrative ${n.name}`}
                            checked={selectedNarrativeIds.includes(n.id)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedNarrativeIds((prev) => (prev.includes(n.id) ? prev : [...prev, n.id]));
                              } else {
                                setSelectedNarrativeIds((prev) => prev.filter((id) => id !== n.id));
                              }
                            }}
                          />
                        </td>
                        <td className="py-3 px-6 font-medium text-white">{n.name}</td>
                        <td className="py-3 px-4 text-slate-400 text-sm">
                          {n.description || "-"}
                        </td>
                        <td className="py-3 px-4 text-center">{n.coinCount}</td>
                        <td className="py-3 px-4 text-center">
                          <Badge variant={n.isActive ? "success" : "neutral"}>
                            {n.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setNarrativeModal({ isOpen: true, mode: "edit", data: n })}
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                if (confirm(`Refresh data for all coins in "${n.name}"?`)) {
                                  refreshNarrativeMutation.mutate(n.id);
                                }
                              }}
                              loading={refreshNarrativeMutation.isPending}
                              title="Refresh data for this narrative"
                            >
                              <RefreshCw className="h-4 w-4 text-cyan-400" />
                            </Button>
                            {n.isActive ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  if (confirm(`Deactivate narrative "${n.name}"?`)) {
                                    deleteNarrativeMutation.mutate(n.id);
                                  }
                                }}
                                loading={deleteNarrativeMutation.isPending}
                                title="Soft-delete (deactivate)"
                              >
                                <Trash2 className="h-4 w-4 text-red-400" />
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => restoreNarrativeMutation.mutate(n.id)}
                                loading={restoreNarrativeMutation.isPending}
                                title="Restore narrative"
                              >
                                <RefreshCw className="h-4 w-4 text-green-400" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}
            </div>
          )}

          {/* Bulk actions for narratives */}
          {activeTab === "narratives" && (
            <BulkActionBar
              selectedCount={selectedNarrativeIds.length}
              actions={[
                {
                  label: "Xóa narratives đã chọn",
                  variant: "danger",
                  onClick: () => bulkDeleteNarrativesMutation.mutate(selectedNarrativeIds),
                  loading: bulkDeleteNarrativesMutation.isPending,
                },
              ]}
              onClear={() => setSelectedNarrativeIds([])}
              result={bulkDeleteNarrativesMutation.data}
            />
          )}

          {/* Coins Tab */}
          {activeTab === "coins" && (
            <div>
              <div className="p-4 border-b border-slate-800">
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-lg font-semibold text-white">Coins</h3>
                  <Button
                    size="sm"
                    onClick={() => setCoinModal({ isOpen: true, mode: "add" })}
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    Add Coin
                  </Button>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  {/* Narrative Filter */}
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-slate-400 mb-1">Filter by Narrative</label>
                    <select
                      value={selectedNarrativeFilter}
                      onChange={(e) => setSelectedNarrativeFilter(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    >
                      <option value="all">All Narratives</option>
                      {narratives?.map((n) => (
                        <option key={n.id} value={n.name}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* Search Input */}
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-slate-400 mb-1">Search Coins</label>
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-500" />
                      <input
                        type="text"
                        placeholder="Search by name or symbol..."
                        value={coinSearchQuery}
                        onChange={(e) => setCoinSearchQuery(e.target.value)}
                        className="w-full pl-10 pr-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
              {coinsLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !coins || coins.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No coins found. Click &quot;Add Coin&quot; to create one.
                </div>
              ) : filteredCoins.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No coins match the current filters.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px]">
                    <thead>
                      <tr className="border-b border-slate-800">
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4 w-10">
                          <input
                            type="checkbox"
                            aria-label="Chọn tất cả coins"
                            checked={Array.isArray(filteredCoins) && filteredCoins.length > 0 && selectedCoinIds.length === filteredCoins.length}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedCoinIds((filteredCoins || []).map((c) => c.id));
                              } else {
                                setSelectedCoinIds([]);
                              }
                            }}
                          />
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">
                          Symbol
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Name
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Binance Spot
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Binance Futures
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          CoinGecko
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Narratives
                        </th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Status
                        </th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCoins.map((c) => (
                        <tr key={c.id} className="border-b border-slate-800/50">
                          <td className="py-3 px-4 text-center">
                            <input
                              type="checkbox"
                              aria-label={`Chọn coin ${c.symbol}`}
                              checked={selectedCoinIds.includes(c.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedCoinIds((prev) => (prev.includes(c.id) ? prev : [...prev, c.id]));
                                } else {
                                  setSelectedCoinIds((prev) => prev.filter((id) => id !== c.id));
                                }
                              }}
                            />
                          </td>
                          <td className="py-3 px-6 font-medium text-white">{c.symbol}</td>
                          <td className="py-3 px-4 text-slate-400">{c.name}</td>
                          <td className="py-3 px-4 text-sm text-slate-500">
                            {c.binanceSpotSymbol || "-"}
                          </td>
                          <td className="py-3 px-4 text-sm text-slate-500">
                            {c.binanceFuturesSymbol || "-"}
                          </td>
                          <td className="py-3 px-4 text-sm text-slate-500">
                            {c.coingeckoId || "-"}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap gap-1">
                              {c.narratives.map((n) => (
                                <Badge key={n} variant="neutral" size="sm">
                                  {n}
                                </Badge>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <Badge variant={c.isActive ? "success" : "neutral"}>
                              {c.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <div className="flex items-center justify-center gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setCoinModal({ isOpen: true, mode: "edit", data: c })}
                              >
                                <Edit2 className="h-4 w-4" />
                              </Button>
                              {c.isActive ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    if (confirm(`Deactivate coin "${c.symbol}"?`)) {
                                      deleteCoinMutation.mutate(c.id);
                                    }
                                  }}
                                  loading={deleteCoinMutation.isPending}
                                  title="Soft-delete (deactivate)"
                                >
                                  <Trash2 className="h-4 w-4 text-red-400" />
                                </Button>
                              ) : (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => restoreCoinMutation.mutate(c.id)}
                                  loading={restoreCoinMutation.isPending}
                                  title="Restore coin"
                                >
                                  <RefreshCw className="h-4 w-4 text-green-400" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === "coins" && (
            <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-400">
              <span>
                Trang {coinPage + 1} · {coinsTotal} coins
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={coinPage === 0} onClick={() => setCoinPage((p) => Math.max(0, p - 1))}>
                  Trước
                </Button>
                <Button size="sm" variant="secondary" disabled={(coinPage + 1) * coinPageSize >= coinsTotal} onClick={() => setCoinPage((p) => p + 1)}>
                  Sau
                </Button>
              </div>
            </div>
          )}

          {/* Bulk actions for coins */}
          {activeTab === "coins" && (
            <BulkActionBar
              selectedCount={selectedCoinIds.length}
              actions={[
                {
                  label: "Xóa coins đã chọn",
                  variant: "danger",
                  onClick: () => bulkDeleteCoinsMutation.mutate(selectedCoinIds),
                  loading: bulkDeleteCoinsMutation.isPending,
                },
              ]}
              onClear={() => setSelectedCoinIds([])}
              result={bulkDeleteCoinsMutation.data}
            />
          )}

          {/* Config Tab */}
          {activeTab === "config" && (
            <div>
              <div className="p-4 border-b border-slate-800">
                <h3 className="text-lg font-semibold text-white">Configuration</h3>
              </div>

              {/* ADMIN-PANEL-REORG: Data Operations — Seed/Refresh chuyển từ header
                  xuống module Vận hành để tránh bấm nhầm ở các tab khác. */}
              <div className="p-4 border-b border-slate-800 space-y-4">
                <h4 className="text-sm font-medium text-slate-400">Data Operations</h4>

                {(seedMutation.isSuccess || refreshMutation.isSuccess) && (
                  <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-3 flex items-center gap-3">
                    <Check className="h-4 w-4 text-green-500 flex-shrink-0" />
                    <span className="text-sm text-green-400">
                      {seedMutation.isSuccess
                        ? (seedMutation.data as { message: string }).message
                        : (refreshMutation.data as { message: string }).message}
                    </span>
                  </div>
                )}
                {(seedMutation.isError || refreshMutation.isError) && (
                  <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 flex items-center gap-3">
                    <AlertCircle className="h-4 w-4 text-red-500 flex-shrink-0" />
                    <span className="text-sm text-red-400">
                      {(seedMutation.error as Error)?.message ||
                        (refreshMutation.error as Error)?.message}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Database className="h-4 w-4 text-slate-400" />
                      <span className="text-sm font-medium text-white">Seed Data</span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Khởi tạo dữ liệu ban đầu (narratives, coins, source status). Bỏ qua nếu
                      dữ liệu đã tồn tại.
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => seedMutation.mutate()}
                      loading={seedMutation.isPending}
                    >
                      Run Seed
                    </Button>
                  </div>

                  <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Play className="h-4 w-4 text-cyan-400" />
                      <span className="text-sm font-medium text-white">Run Refresh</span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Chạy vòng refresh đầy đủ: dữ liệu thị trường → features → health →
                      intelligence → Square. Tác vụ nặng.
                    </p>
                    <Button size="sm" onClick={() => refreshMutation.mutate()} loading={refreshMutation.isPending}>
                      Run Refresh
                    </Button>
                  </div>
                </div>
              </div>

              {/* Scheduler Config */}
              <div className="p-4 border-b border-slate-800">
                <h4 className="text-sm font-medium text-slate-400 mb-4">Scheduler Settings</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Enable Scheduler</label>
                    <select
                      value={String(schedulerEnabled)}
                      onChange={(e) => setSchedulerEnabled(e.target.value === "true")}
                      className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    >
                      <option value="true">Enabled</option>
                      <option value="false">Disabled</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Refresh Mode</label>
                    <select
                      value={schedulerMode}
                      onChange={(e) => setSchedulerMode(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    >
                      <option value="daily">Daily at specific time</option>
                      <option value="interval">Interval (every X hours)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Hour (Vietnam Time)</label>
                    <input
                      type="number"
                      min="0"
                      max="23"
                      value={schedulerHour}
                      onChange={(e) => setSchedulerHour(parseInt(e.target.value))}
                      className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Interval Hours</label>
                    <input
                      type="number"
                      min="1"
                      max="24"
                      value={schedulerInterval}
                      onChange={(e) => setSchedulerInterval(parseInt(e.target.value))}
                      placeholder="e.g., 4 = every 4 hours"
                      className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                    <p className="text-xs text-slate-500 mt-1">Set to 0 to use daily time mode</p>
                  </div>
                </div>
                <div className="flex items-center justify-between mt-4">
                  <div className="p-3 bg-slate-800/50 rounded-lg">
                    <p className="text-xs text-slate-400">
                      <strong>Note:</strong> Restart the backend server to apply scheduler changes.
                      Current timezone: Vietnam (UTC+7)
                    </p>
                  </div>
                  <Button
                    onClick={handleSaveScheduler}
                    loading={schedulerConfigMutation.isPending}
                    disabled={schedulerSaved}
                  >
                    {schedulerSaved ? "Saved" : "Save"}
                  </Button>
                </div>
              </div>

              {configsLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !configs || configs.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No configs found. Click &quot;Seed Data&quot; to initialize default configs.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px]">
                    <thead>
                      <tr className="border-b border-slate-800">
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">
                          Type
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Key
                        </th>
                        <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Value
                        </th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Version
                        </th>
                        <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {configs.map((c) => (
                        <tr key={c.id} className="border-b border-slate-800/50">
                          <td className="py-3 px-6">
                            <Badge variant="neutral">{c.configType}</Badge>
                          </td>
                          <td className="py-3 px-4 font-medium text-white">{c.configKey}</td>
                          <td className="py-3 px-4">
                            {editingConfigId === c.id ? (
                              <textarea
                                value={editingConfigValue}
                                onChange={(e) => {
                                  setEditingConfigValue(e.target.value);
                                  setSaveConfigError(null);
                                }}
                                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-white text-sm font-mono"
                                rows={4}
                              />
                            ) : (
                              <pre className="text-xs text-slate-400 max-w-md overflow-x-auto">
                                {JSON.stringify(c.configValue, null, 2)}
                              </pre>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center text-slate-500">v{c.version}</td>
                          <td className="py-3 px-4 text-center">
                            {editingConfigId === c.id ? (
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  onClick={() => {
                                    try {
                                      const parsed = JSON.parse(editingConfigValue);
                                      saveConfigMutation.mutate({
                                        configType: c.configType,
                                        configKey: c.configKey,
                                        configValue: parsed,
                                        description: c.description || undefined,
                                      });
                                    } catch {
                                      setSaveConfigError("Invalid JSON");
                                    }
                                  }}
                                  disabled={saveConfigMutation.isPending}
                                  className="text-xs text-green-400 hover:text-green-300 disabled:opacity-50"
                                >
                                  Save
                                </button>
                                <button
                                  onClick={() => {
                                    setEditingConfigId(null);
                                    setSaveConfigError(null);
                                  }}
                                  className="text-xs text-gray-400 hover:text-gray-300"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => {
                                  setEditingConfigId(c.id);
                                  setEditingConfigValue(JSON.stringify(c.configValue, null, 2));
                                  setSaveConfigError(null);
                                }}
                                className="text-xs text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {saveConfigError && editingConfigId && (
                    <div className="mt-3 text-xs text-red-400">{saveConfigError}</div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Logs Tab */}
          {activeTab === "logs" && (
            <div>
              {logsLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !logs || logs.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No logs found. Run a refresh to see logs here.
                </div>
              ) : (
                <div className="overflow-x-auto">
                <table className="w-full min-w-[640px]">
                  <thead>
                    <tr className="border-b border-slate-800">
                      <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6 whitespace-nowrap">
                        Job
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Status
                      </th>
                      <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Started
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Duration
                      </th>
                      <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">
                        Records
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((log: unknown, index: number) => {
                      const l = log as {
                        id: number;
                        jobName: string;
                        status: string;
                        startedAt: string;
                        duration: number | null;
                        recordsProcessed: number;
                      };
                      return (
                        <tr key={l.id || index} className="border-b border-slate-800/50">
                          <td className="py-3 px-6 font-medium text-white">{l.jobName}</td>
                          <td className="py-3 px-4 text-center">
                            <Badge
                              variant={
                                l.status === "COMPLETED"
                                  ? "success"
                                  : l.status === "FAILED"
                                  ? "danger"
                                  : "warning"
                              }
                            >
                              {l.status}
                            </Badge>
                          </td>
                          <td className="py-3 px-4 text-sm text-slate-400">
                            {new Date(l.startedAt).toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-center text-slate-500">
                            {l.duration !== null ? `${l.duration}s` : "-"}
                          </td>
                          <td className="py-3 px-4 text-center text-slate-500">
                            {l.recordsProcessed}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              )}
            </div>
          )}

          {/* Rule Versions Tab */}
          {/* ADMIN-PANEL-REORG: Rule Engine — gộp Rule Versions + Rules vào một
              panel 2 cột: trái = versions (weights), phải = rules của version
              đang chọn (mặc định active). */}
          {activeTab === "rule-engine" && (
            <div className="p-4 md:p-6 space-y-6">
              {dryRunMutation.data && (
                <div className="bg-slate-800/50 border border-slate-700 rounded-lg p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-white">
                      Dry run v{dryRunMutation.data.version} — mô phỏng trên {dryRunMutation.data.sampleSize} coin (ngày {dryRunMutation.data.dateUsed})
                    </h3>
                    <button
                      onClick={() => dryRunMutation.reset()}
                      className="text-xs text-slate-400 hover:text-white"
                    >
                      ✕ Đóng
                    </button>
                  </div>
                  <p className="text-xs text-slate-400">
                    <span className="text-amber-400 font-medium">{dryRunMutation.data.changedCount}</span>/{dryRunMutation.data.sampleSize} coin sẽ đổi signal nếu activate version này. Chưa ghi gì vào DB.
                  </p>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {Object.entries(dryRunMutation.data.distribution?.current ?? {}).map(([sig, n]) => (
                      <span key={`c-${sig}`} className="rounded bg-slate-900 px-2 py-0.5 text-slate-400">
                        hiện tại {sig}: <span className="text-slate-200">{n as number}</span>
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {Object.entries(dryRunMutation.data.distribution?.dryRun ?? {}).map(([sig, n]) => (
                      <span key={`d-${sig}`} className="rounded bg-slate-900 px-2 py-0.5 text-slate-400">
                        dry run {sig}: <span className="text-cyan-400">{n as number}</span>
                      </span>
                    ))}
                  </div>
                  {dryRunMutation.data.changedCount > 0 && (
                    <div className="overflow-x-auto max-h-48">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-700 text-left text-slate-500">
                            <th className="py-1.5 pr-3">Coin</th>
                            <th className="py-1.5 pr-3">Hiện tại</th>
                            <th className="py-1.5 pr-3">Dry run</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dryRunMutation.data.changed.map((c: { coinId: number; symbol: string; currentSignal: string | null; dryRunSignal: string }) => (
                            <tr key={c.coinId} className="border-b border-slate-800/50">
                              <td className="py-1.5 pr-3 font-medium text-white">{c.symbol}</td>
                              <td className="py-1.5 pr-3 text-slate-400">{c.currentSignal ?? "—"}</td>
                              <td className="py-1.5 pr-3 text-cyan-400">{c.dryRunSignal}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              {dryRunMutation.isError && (
                <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-sm text-red-400">
                  Dry run lỗi: {dryRunMutation.error instanceof Error ? dryRunMutation.error.message : "Unknown"}
                </div>
              )}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-white">Rule Engine</h2>
                <span className="text-xs text-gray-400 hidden lg:inline">
                  Version xác định trọng số — rules sinh điểm theo version đang chọn
                </span>
                <Button
                  variant="secondary"
                  onClick={() => setRuleVersionModal({ isOpen: true })}
                >
                  <Plus className="h-4 w-4 mr-2" />
                  New Version
                </Button>
              </div>

              {ruleVersionsLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : !ruleVersions || ruleVersions.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No rule versions found.
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                  {/* Cột trái — Versions */}
                  <div className="lg:col-span-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-300">Versions</h3>
                      <span className="text-[11px] text-slate-500">
                        {ruleVersions.length} version(s)
                      </span>
                    </div>
                    {ruleVersions.map((v: any) => {
                      const selected = (ruleEngineVersionId ?? null) === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setRuleEngineVersionId(v.id)}
                          className={`w-full text-left rounded-lg border p-3 transition-colors ${
                            selected
                              ? "border-cyan-500 bg-cyan-500/10"
                              : "border-slate-800 bg-slate-900/50 hover:border-slate-600"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-sm text-white">v{v.version}</span>
                            {v.isActive ? (
                              <span className="rounded-full bg-green-900/50 px-2 py-0.5 text-[10px] font-medium text-green-400">
                                ● Active
                              </span>
                            ) : (
                              <span className="flex items-center gap-2">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    dryRunMutation.mutate(v.id);
                                  }}
                                  disabled={dryRunMutation.isPending}
                                  title="Mô phỏng signal version này trên dữ liệu mới nhất (không ghi DB)"
                                  className="text-[10px] text-amber-400 hover:text-amber-300 underline underline-offset-2 disabled:opacity-50"
                                >
                                  Dry run
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    activateRuleVersionMutation.mutate(v.id);
                                  }}
                                  disabled={activateRuleVersionMutation.isPending}
                                  className="text-[10px] text-blue-400 hover:text-blue-300 underline underline-offset-2 disabled:opacity-50"
                                >
                                  Activate
                                </button>
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-gray-300 line-clamp-2">
                            {v.description ?? "—"}
                          </p>
                          <p className="mt-1.5 text-[10px] text-gray-500 font-mono">
                            T:{v.healthWeights.trend} D:{v.healthWeights.derivative}{" "}
                            V:{v.healthWeights.volume} M:{v.healthWeights.momentum}
                          </p>
                          <p className="mt-1 text-[10px] text-gray-600">
                            {v.activatedAt
                              ? `Kích hoạt ${new Date(v.activatedAt).toLocaleDateString("vi-VN")}`
                              : "Chưa kích hoạt"}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Cột phải — Rules của version đang chọn */}
                  <div className="lg:col-span-3 space-y-3">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="text-sm font-semibold text-slate-300 whitespace-nowrap">
                          Rules
                        </h3>
                        <select
                          value={ruleEngineVersionId ?? "active"}
                          onChange={(e) =>
                            setRuleEngineVersionId(
                              e.target.value === "active" ? null : Number(e.target.value)
                            )
                          }
                          className="max-w-[220px] px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                        >
                          <option value="active">
                            {(() => {
                              const av = ruleVersions.find((v: any) => v.isActive);
                              return av ? `Active — v${av.version}` : "Active version";
                            })()}
                          </option>
                          {ruleVersions.map((v: any) => (
                            <option key={v.id} value={v.id}>
                              v{v.version}
                              {v.isActive ? " (active)" : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                      <Button
                        variant="secondary"
                        onClick={() => setRuleModal({ isOpen: true, mode: "add" })}
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Rule
                      </Button>
                    </div>

                    {rulesLoading ? (
                      <div className="py-10 text-center">
                        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
                      </div>
                    ) : !rules || rules.length === 0 ? (
                      <div className="py-10 text-center text-slate-500 text-sm">
                        Không có rule nào cho version này.
                      </div>
                    ) : (
                      rules.map((rule: any) => (
                        <div key={rule.id} className="bg-slate-800/50 border border-slate-700 rounded-lg p-4">
                          <div className="flex items-center justify-between mb-2 gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-mono bg-slate-700 px-2 py-1 rounded text-white">
                                P{rule.priority}
                              </span>
                              <span className={`text-xs font-medium px-2 py-1 rounded ${
                                rule.signal === 'STRONG_WATCH' ? 'bg-green-900/50 text-green-400' :
                                rule.signal === 'WATCH' ? 'bg-blue-900/50 text-blue-400' :
                                rule.signal === 'OBSERVE' ? 'bg-yellow-900/50 text-yellow-400' :
                                rule.signal === 'CAUTION' ? 'bg-orange-900/50 text-orange-400' :
                                'bg-red-900/50 text-red-400'
                              }`}>
                                {rule.signal}
                              </span>
                              {/* ADMIN-PANEL-REORG: chip version của rule */}
                              {rule.ruleVersionId != null && (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-700/60 text-cyan-300">
                                  v{ruleVersions.find((v: any) => v.id === rule.ruleVersionId)?.version ?? rule.ruleVersionId}
                                </span>
                              )}
                              <span className="text-xs text-gray-400 hidden sm:inline">
                                Logic: {rule.logicOperator}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0">
                              <button
                                onClick={() => setRuleModal({ isOpen: true, mode: "edit", data: rule })}
                                className="text-xs text-blue-400 hover:text-blue-300"
                              >
                                <Edit2 className="h-4 w-4" />
                              </button>
                              <button
                                onClick={() => deactivateRuleMutation.mutate(rule.id)}
                                disabled={deactivateRuleMutation.isPending}
                                className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>

                          <div className="mb-2">
                            <p className="text-xs text-gray-500 mb-1">Conditions:</p>
                            <div className="flex flex-wrap gap-2">
                              {(rule.conditions || []).map((cond: RuleCondition, idx: number) => (
                                <span key={idx} className="text-xs bg-slate-700 px-2 py-1 rounded text-gray-300">
                                  {cond.field} {cond.operator} {cond.value}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div>
                            <p className="text-xs text-gray-500 mb-1">Reason Template:</p>
                            <p className="text-xs text-gray-400 italic">
                              {rule.reasonTemplate || '—'}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ADMIN-PANEL-REORG: Events — filter risk/type + badge hết hạn,
              không hạ vào Coins (event_risks là input P4, liên kết cả narrative). */}
          {activeTab === "events" && (
            <div>
              {eventsLoading ? (
                <div className="py-12 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <h2 className="text-lg font-semibold text-white">Event Risks</h2>
                    <label className="flex items-center gap-2 text-xs text-slate-400">
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả events"
                        checked={Array.isArray(events) && events.length > 0 && selectedEventIds.length === events.length}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedEventIds((events || []).map((ev: any) => ev.id));
                          } else {
                            setSelectedEventIds([]);
                          }
                        }}
                      />
                      Chọn tất cả
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={syncUnlocksMutation.isPending}
                        onClick={() => syncUnlocksMutation.mutate()}
                        title="Kéo lịch unlock token từ UNLOCK_DATA_URL (nếu cấu hình) vào event_risks"
                      >
                        <RefreshCw className="h-3.5 w-3.5 mr-1" />
                        Sync unlocks
                      </Button>
                      {syncUnlocksMutation.isSuccess && (
                        <span className="text-xs text-green-400">
                          {syncUnlocksMutation.data.configured
                            ? `Sync: ${syncUnlocksMutation.data.upserted}/${syncUnlocksMutation.data.fetched} events`
                            : "UNLOCK_DATA_URL chưa cấu hình"}
                        </span>
                      )}
                      <select
                        value={eventStatusFilter}
                        onChange={(e) => setEventStatusFilter(e.target.value as "all" | "active" | "expired")}
                        className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                      >
                        <option value="active">Còn hiệu lực</option>
                        <option value="expired">Đã hết hạn</option>
                        <option value="all">Tất cả trạng thái</option>
                      </select>
                      <select
                        value={eventRiskFilter}
                        onChange={(e) => setEventRiskFilter(e.target.value)}
                        className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                      >
                        <option value="all">Mọi risk level</option>
                        <option value="CRITICAL">CRITICAL</option>
                        <option value="HIGH">HIGH</option>
                        <option value="MEDIUM">MEDIUM</option>
                        <option value="LOW">LOW</option>
                      </select>
                      <select
                        value={eventTypeFilter}
                        onChange={(e) => setEventTypeFilter(e.target.value)}
                        className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                      >
                        <option value="all">Mọi event type</option>
                        {Array.from(new Set((events ?? []).map((ev: any) => ev.eventType).filter(Boolean))).map((t) => (
                          <option key={String(t)} value={String(t)}>
                            {String(t)}
                          </option>
                        ))}
                      </select>
                      <Button
                        variant="secondary"
                        onClick={() => setEventModal({ isOpen: true, mode: "add" })}
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Event
                      </Button>
                    </div>
                  </div>

                  {(() => {
                    const today = new Date().toISOString().slice(0, 10);
                    const filtered = (events ?? []).filter((ev: any) => {
                      const expired = ev.expiresAt ? String(ev.expiresAt).slice(0, 10) < today : false;
                      if (eventStatusFilter === "active" && expired) return false;
                      if (eventStatusFilter === "expired" && !expired) return false;
                      if (eventRiskFilter !== "all" && ev.riskLevel !== eventRiskFilter) return false;
                      if (eventTypeFilter !== "all" && ev.eventType !== eventTypeFilter) return false;
                      if (globalQuery) {
                        const haystack = [ev.title, ev.eventType, ev.riskLevel, ev.coinSymbol, ev.narrativeName]
                          .filter(Boolean)
                          .join(" ")
                          .toLowerCase();
                        if (!haystack.includes(globalQuery)) return false;
                      }
                      return true;
                    });
                    if (!events || events.length === 0) {
                      return <p className="text-slate-500 text-center py-8">No event risks found.</p>;
                    }
                    if (filtered.length === 0) {
                      return (
                        <p className="text-slate-500 text-center py-8">
                          Không có event nào khớp bộ lọc ({events.length} event tổng cộng).
                        </p>
                      );
                    }
                    return (
                      <>
                        <p className="text-[11px] text-slate-500">
                          Hiển thị {filtered.length}/{events.length} event
                        </p>
                        <div className="space-y-2">
                          {filtered.map((event: any) => {
                            const expired = event.expiresAt
                              ? String(event.expiresAt).slice(0, 10) < today
                              : false;
                            return (
                              <div
                                key={event.id}
                                className={`rounded p-3 border ${
                                  expired
                                    ? "bg-slate-800/30 border-slate-800 opacity-75"
                                    : "bg-slate-800/50 border-slate-700"
                                }`}
                              >
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                                    <input
                                      type="checkbox"
                                      aria-label={`Chọn event ${event.title}`}
                                      checked={selectedEventIds.includes(event.id)}
                                      onChange={(e) => {
                                        if (e.target.checked) {
                                          setSelectedEventIds((prev) => (prev.includes(event.id) ? prev : [...prev, event.id]));
                                        } else {
                                          setSelectedEventIds((prev) => prev.filter((id) => id !== event.id));
                                        }
                                      }}
                                    />
                                    <span className="text-sm font-medium text-white break-words">{event.title}</span>
                                    <span className={`text-xs px-2 py-0.5 rounded ${
                                      event.riskLevel === 'CRITICAL' ? 'bg-red-900/50 text-red-400' :
                                      event.riskLevel === 'HIGH' ? 'bg-orange-900/50 text-orange-400' :
                                      event.riskLevel === 'MEDIUM' ? 'bg-yellow-900/50 text-yellow-400' :
                                      'bg-green-900/50 text-green-400'
                                    }`}>
                                      {event.riskLevel}
                                    </span>
                                    {expired && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-400 uppercase tracking-wide">
                                        Đã hết hạn
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex gap-2 flex-shrink-0">
                                    <button
                                      onClick={() => setEventModal({ isOpen: true, mode: "edit", data: event })}
                                      className="text-xs text-blue-400 hover:text-blue-300"
                                    >
                                      <Edit2 className="h-4 w-4" />
                                    </button>
                                    <button
                                      onClick={() => deactivateEventMutation.mutate(event.id)}
                                      className="text-xs text-red-400 hover:text-red-300"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </button>
                                  </div>
                                </div>
                                <div className="mt-1 text-xs text-gray-400">
                                  {event.eventType} | {event.eventDate} | Score: {event.riskScore ?? '—'}
                                  {event.expiresAt && ` | Hết hạn: ${String(event.expiresAt).slice(0, 10)}`}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          {/* Bulk actions for events */}
          {activeTab === "events" && (
            <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-400">
              <span>Trang {eventPage + 1} · {eventsTotal} events</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={eventPage === 0} onClick={() => setEventPage((p) => Math.max(0, p - 1))}>
                  Trước
                </Button>
                <Button size="sm" variant="secondary" disabled={(eventPage + 1) * eventPageSize >= eventsTotal} onClick={() => setEventPage((p) => p + 1)}>
                  Sau
                </Button>
              </div>
            </div>
          )}

          {activeTab === "events" && (
            <BulkActionBar
              selectedCount={selectedEventIds.length}
              actions={[
                {
                  label: "Xóa events đã chọn",
                  variant: "danger",
                  onClick: () => {
                    if (window.confirm(`Xóa ${selectedEventIds.length} event đã chọn?`)) {
                      bulkDeleteEventsMutation.mutate(selectedEventIds);
                    }
                  },
                  loading: bulkDeleteEventsMutation.isPending,
                },
              ]}
              onClear={() => setSelectedEventIds([])}
              result={bulkDeleteEventsMutation.data}
            />
          )}

           {activeTab === "alerts" && (
             <div className="space-y-6">
               <div>
                 <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
                   <h2 className="text-lg font-semibold text-white">Alert Rules</h2>
                   <label className="flex items-center gap-2 text-xs text-slate-400">
                     <input
                       type="checkbox"
                       aria-label="Chọn tất cả alert rules"
                       checked={Array.isArray(alertRulesData) && alertRulesData.length > 0 && selectedAlertRuleIds.length === alertRulesData.length}
                       onChange={(e) => {
                         if (e.target.checked) {
                           setSelectedAlertRuleIds((alertRulesData || []).map((r: any) => r.id));
                         } else {
                           setSelectedAlertRuleIds([]);
                         }
                       }}
                     />
                     Chọn tất cả
                   </label>
                   <div className="flex flex-wrap items-center gap-2">
                     <Button
                       variant="secondary"
                       loading={resetFlaggedAlertsMutation.isPending}
                       onClick={() => {
                         if (window.confirm("Đánh dấu đã xử lý toàn bộ cảnh báo chưa ack?")) {
                           resetFlaggedAlertsMutation.mutate();
                         }
                       }}
                       title="Acknowledge toàn bộ alert history chưa được xử lý"
                     >
                       <Bell className="h-4 w-4 mr-2" />
                       Reset flagged alerts
                     </Button>
                     <Button
                       variant="secondary"
                       loading={evaluateAlertsMutation.isPending}
                       onClick={() => evaluateAlertsMutation.mutate()}
                       title="Quét toàn bộ rule active so với điểm mới nhất (cũng tự chạy sau mỗi lần refresh)"
                     >
                       <Play className="h-4 w-4 mr-2" />
                       Evaluate now
                     </Button>
                     <Button
                       variant="secondary"
                       onClick={() => setAlertRuleModal({ isOpen: true, mode: "add" })}
                     >
                       <Plus className="h-4 w-4 mr-2" />
                       Add Rule
                     </Button>
                   </div>
                 </div>
                 {resetFlaggedAlertsMutation.isError && (
                   <AdminError
                     message={
                       resetFlaggedAlertsMutation.error instanceof Error
                         ? resetFlaggedAlertsMutation.error.message
                         : "Không reset được cảnh báo"
                     }
                   />
                 )}
                 {resetFlaggedAlertsMutation.isSuccess && (
                   <p className="text-xs text-green-400">
                     Đã đánh dấu xử lý {resetFlaggedAlertsMutation.data.processed} cảnh báo.
                   </p>
                 )}
                 {evaluateAlertsMutation.data && (
                   <div className="bg-slate-800/50 border border-slate-700 rounded p-3 text-xs text-slate-300 mb-3">
                     Kết quả quét: {evaluateAlertsMutation.data.rulesEvaluated} rules · {evaluateAlertsMutation.data.coinsChecked} coins ·{" "}
                     <span className="text-cyan-400 font-medium">{evaluateAlertsMutation.data.alertsFired} alert fire</span> ·{" "}
                     {evaluateAlertsMutation.data.alertsDispatched} đã gửi kênh ngoài
                     {(evaluateAlertsMutation.data.errors ?? []).length > 0 && (
                       <span className="text-red-400"> · {evaluateAlertsMutation.data.errors.length} lỗi</span>
                     )}
                     <span className="block mt-1 text-slate-500">
                       Rules cũng được tự động quét sau mỗi lần refresh dữ liệu. Alert fire mỗi coin/rule tối đa 1 lần/ngày.
                     </span>
                   </div>
                 )}
                 {alertRulesLoading ? (
                   <AdminLoading label="Đang tải alert rules…" />
                 ) : (
                   <div className="space-y-2">
                     {alertRulesData?.map((rule: any) => (
                       <div key={rule.id} className="bg-slate-800/50 border border-slate-700 rounded p-3">
                         <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                           <div className="min-w-0 flex items-center gap-2">
                             <input
                               type="checkbox"
                               aria-label={`Chọn alert rule ${rule.name}`}
                               checked={selectedAlertRuleIds.includes(rule.id)}
                               onChange={(e) => {
                                 if (e.target.checked) {
                                   setSelectedAlertRuleIds((prev) => (prev.includes(rule.id) ? prev : [...prev, rule.id]));
                                 } else {
                                   setSelectedAlertRuleIds((prev) => prev.filter((id) => id !== rule.id));
                                 }
                               }}
                             />
                             <span className="text-sm font-medium text-white break-words">{rule.name}</span>
                             <span className="ml-2 text-xs text-gray-400">{rule.scope}</span>
                             <span className="ml-2 text-xs text-gray-400">{rule.triggerType} = {rule.triggerValue}</span>
                           </div>
                           <div className="flex items-center gap-2">
                             <span className={`text-xs px-2 py-0.5 rounded ${rule.isActive ? 'bg-green-900/50 text-green-400' : 'bg-gray-700 text-gray-400'}`}>
                               {rule.isActive ? 'Active' : 'Inactive'}
                             </span>
                             <button
                               onClick={() => setAlertRuleModal({ isOpen: true, mode: "edit", data: rule })}
                               className="text-xs text-blue-400 hover:text-blue-300"
                             >
                               <Edit2 className="h-4 w-4" />
                             </button>
                             <button
                               onClick={() => deleteAlertRuleMutation.mutate(rule.id)}
                               disabled={deleteAlertRuleMutation.isPending}
                               className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                             >
                               <Trash2 className="h-4 w-4" />
                             </button>
                           </div>
                         </div>
                       </div>
                     ))}
                   </div>
                 )}
               </div>

              <div>
                <h2 className="text-lg font-semibold text-white mb-4">Alert History</h2>
                {alertHistoryLoading ? (
                  <AdminLoading label="Đang tải alert history…" />
                ) : filteredAlertHistory.length === 0 ? (
                  <p className="text-sm text-slate-500 py-6 text-center">
                    {globalQuery ? "Không có cảnh báo nào khớp tìm kiếm." : "Chưa có alert history."}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {filteredAlertHistory.map((alert: any) => (
                      <div key={alert.id} className="bg-slate-800/50 border border-slate-700 rounded p-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-sm font-medium text-white break-words">{alert.ruleName}</span>
                            <span className="ml-2 text-xs text-gray-400">{alert.triggerType}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            {alert.acknowledged ? (
                              <span className="text-xs text-green-400">Acknowledged</span>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => acknowledgeAlertMutation.mutate({ historyId: alert.id, acknowledgedBy: "admin" })}
                              >
                                Acknowledge
                              </Button>
                            )}
                          </div>
                        </div>
                        <div className="mt-1 text-xs text-gray-400">
                          {new Date(alert.triggeredAt).toLocaleString()}
                          {alert.triggerDetail?.coinSymbol && (
                            <span className="ml-2 text-cyan-400">
                              {String(alert.triggerDetail.coinSymbol)}
                              {typeof alert.triggerDetail.value === "number" && typeof alert.triggerDetail.threshold === "number"
                                ? ` · ${alert.triggerDetail.value.toFixed(1)} (ngưỡng ${alert.triggerDetail.threshold})`
                                : ""}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Bulk actions for alerts */}
          {activeTab === "alerts" && (
            <BulkActionBar
              selectedCount={selectedAlertRuleIds.length}
              actions={[
                {
                  label: "Xóa alert rules đã chọn",
                  variant: "danger",
                  onClick: () => {
                    if (window.confirm(`Xóa ${selectedAlertRuleIds.length} alert rule đã chọn?`)) {
                      bulkDeleteAlertsMutation.mutate(selectedAlertRuleIds);
                    }
                  },
                  loading: bulkDeleteAlertsMutation.isPending,
                },
              ]}
              onClear={() => setSelectedAlertRuleIds([])}
              result={bulkDeleteAlertsMutation.data}
            />
          )}

                     {activeTab === "radar-config" && <RadarConfigSection />}
           {activeTab === "audit" && (
             <div>
               <div className="p-4 border-b border-slate-800 flex flex-wrap items-center gap-3">
                 <h3 className="text-lg font-semibold text-white">Audit Log</h3>
                 <input
                   type="text"
                   placeholder="Tìm action/entity..."
                   value={auditQuery}
                   onChange={(e) => setAuditQuery(e.target.value)}
                   className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                 />
                 <input
                   type="text"
                   placeholder="entityType (narrative, coin, event, alert_rule)"
                   value={auditEntityType}
                   onChange={(e) => setAuditEntityType(e.target.value)}
                   className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                 />
                 <input
                   type="text"
                   placeholder="action (bulk_soft_delete, ...)"
                   value={auditAction}
                   onChange={(e) => setAuditAction(e.target.value)}
                   className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
                 />
               </div>
               {auditLogLoading ? (
                 <div className="py-12 text-center">
                   <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
                 </div>
               ) : !auditLogData || auditLogData.length === 0 ? (
                 <div className="py-12 text-center text-slate-500">No audit events yet.</div>
               ) : (
                 <div className="overflow-x-auto">
                   <table className="w-full min-w-[760px]">
                     <thead>
                       <tr className="border-b border-slate-800">
                         <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">Time</th>
                         <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Action</th>
                         <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Entity</th>
                         <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Detail</th>
                       </tr>
                     </thead>
                     <tbody>
                       {auditLogData.map((row: any) => (
                         <tr key={row.id} className="border-b border-slate-800/50">
                           <td className="py-3 px-6 text-slate-400 text-sm">{new Date(row.createdAt).toLocaleString()}</td>
                           <td className="py-3 px-4 text-white">{row.action}</td>
                           <td className="py-3 px-4 text-slate-400">{row.entityType} #{row.entityId}</td>
                           <td className="py-3 px-4 text-slate-400 text-sm">{JSON.stringify(row.detail || {})}</td>
                         </tr>
                       ))}
                     </tbody>
                   </table>
                 </div>
               )}
             </div>
           )}
           {activeTab === "analytics" && (
            <div className="space-y-6">
              <MoversPipelineSection />
              <CatalystSyncSection />
              <CatalystCoverageSection />
              <div>
                <h2 className="text-lg font-semibold text-white mb-4">Rule Effectiveness</h2>
                {ruleEffectivenessLoading ? (
                  <div className="py-8 text-center">
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-gray-700 text-left text-gray-400">
                          <th className="pb-2">Rule</th>
                          <th className="pb-2">Signal</th>
                          <th className="pb-2">Priority</th>
                          <th className="pb-2">Active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ruleEffectiveness?.map((rule: any) => (
                          <tr key={rule.ruleId} className="border-b border-gray-800">
                            <td className="py-2 text-white">Rule #{rule.ruleId}</td>
                            <td className="py-2">{rule.signal}</td>
                            <td className="py-2">{rule.priority}</td>
                            <td className="py-2">{rule.isActive ? 'Yes' : 'No'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h2 className="text-lg font-semibold text-white mb-4">Narrative Performance</h2>

                {narrativePerformanceLoading ? (
                  <div className="py-8 text-center">
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-cyan-500 mx-auto" />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {narrativePerformance?.map((narrative: any) => (
                      <div key={narrative.narrativeId} className="bg-slate-800/50 border border-slate-700 rounded p-4">
                        <h3 className="text-sm font-medium text-white mb-2">{narrative.narrativeName}</h3>
                        <div className="space-y-1">
                          {narrative.history.slice(0, 5).map((point: any, idx: number) => (
                            <div key={idx} className="flex justify-between text-xs">
                              <span className="text-gray-400">{point.date}</span>
                              <span className="text-white">{point.healthScore?.toFixed(1) ?? '—'}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* AUTH-01: Access module — user-auth toggle + admin login entry */}
          {activeTab === "llm" && (
            <div className="space-y-6">
              <LlmMonitorSection />
              <LlmProvidersSection />
            </div>
          )}
          {activeTab === "backtest" && <BacktestSection />}
          {activeTab === "auth" && <AuthSettingsSection />}

          {/* ACC-MGMT: Access module — end-user + admin account management */}
          {activeTab === "accounts" && <AccountsSection />}

          {activeTab === "chat-report" && (
            <div className="space-y-6">
              <ChatReportSection />
              <ChatAnalyticsSection />
            </div>
          )}
        </CardContent>
      </Card>

      {ruleModal.isOpen && (
        <RuleModal
          isOpen={ruleModal.isOpen}
          mode={ruleModal.mode}
          data={ruleModal.data}
          onClose={() => setRuleModal({ isOpen: false, mode: 'add' })}
          onCreate={async (data) => await createRuleMutation.mutateAsync(data)}
          onUpdate={async (id, data) => await updateRuleMutation.mutateAsync({ id, data })}
        />
      )}

      {ruleVersionModal.isOpen && (
        <RuleVersionModal
          isOpen={ruleVersionModal.isOpen}
          onClose={() => setRuleVersionModal({ isOpen: false })}
          onCreate={async (data) => await createRuleVersionMutation.mutateAsync(data)}
        />
      )}

      {eventModal.isOpen && (
        <EventModal
          isOpen={eventModal.isOpen}
          mode={eventModal.mode}
          data={eventModal.data}
          onClose={() => setEventModal({ isOpen: false, mode: 'add' })}
          onCreate={async (data) => await createEventMutation.mutateAsync(data)}
          onUpdate={async (id, data) => await updateEventMutation.mutateAsync({ id, data })}
        />
      )}

      {alertRuleModal.isOpen && (
        <AlertRuleModal
          isOpen={alertRuleModal.isOpen}
          mode={alertRuleModal.mode}
          data={alertRuleModal.data}
          onClose={() => setAlertRuleModal({ isOpen: false, mode: 'add' })}
          onCreate={async (data) => await createAlertRuleMutation.mutateAsync(data)}
          onUpdate={async (id, data) => await updateAlertRuleMutation.mutateAsync({ id, data })}
        />
      )}
    </div>
  );
}