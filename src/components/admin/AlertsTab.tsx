"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { BulkActionBar } from "@/components/admin/BulkActionBar";
import { SelectAllCheckbox } from "@/components/admin/SelectAllCheckbox";
import { AdminError, AdminLoading } from "@/components/admin/AdminState";
import { toast } from "@/components/ui/Toast";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { useModalA11y } from "@/lib/hooks/use-modal-a11y";
import { useModalState } from "@/lib/hooks/use-modal-state";
import { Bell, Download, Edit2, Eye, Play, Plus, Search, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import * as alertsApi from "@/lib/admin/alerts-api";
import { downloadCsvExport } from "@/lib/admin/csv";

export function AlertsTab() {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRuleIds, setSelectedRuleIds] = useState<number[]>([]);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<number[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<number[] | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const { modal, setModal } = useModalState();
  const debouncedSearch = useDebouncedValue(searchQuery, 300);
  const query = debouncedSearch.trim().toLowerCase();
  const historyPageSize = 50;

  const { data: rules, isLoading: rulesLoading } = useQuery({
    queryKey: ["admin", "alert-rules"],
    queryFn: alertsApi.fetchAlertRules,
  });

  const { data: historyResult, isLoading: historyLoading } = useQuery({
    queryKey: ["admin", "alert-history", historyPage, debouncedSearch],
    queryFn: () =>
      alertsApi.fetchAlertHistory({
        limit: historyPageSize,
        offset: historyPage * historyPageSize,
        q: debouncedSearch.trim() || undefined,
      }),
  });
  const history = historyResult?.items ?? [];
  const historyTotal = historyResult?.total ?? 0;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "alert-rules"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "alert-history"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
  };

  const createMutation = useMutation({
    mutationFn: alertsApi.createAlertRule,
    onSuccess: () => {
      invalidate();
      setModal({ isOpen: false, mode: "add" });
      toast.success("Đã tạo alert rule");
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => alertsApi.updateAlertRule(id, data),
    onSuccess: () => {
      invalidate();
      setModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu alert rule");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: alertsApi.deleteAlertRule,
    onSuccess: () => {
      invalidate();
      toast.success("Đã xoá alert rule");
    },
  });

  const acknowledgeMutation = useMutation({
    mutationFn: (historyId: number) => alertsApi.acknowledgeAlert(historyId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "alert-history"] });
    },
  });

  const resetFlaggedMutation = useMutation({
    mutationFn: (ids?: number[]) => alertsApi.resetFlaggedAlerts(ids),
    onSuccess: () => {
      setSelectedHistoryIds([]);
      invalidate();
      toast.success("Đã đánh dấu xử lý cảnh báo");
    },
  });

  const evaluateMutation = useMutation({
    mutationFn: (dryRun?: boolean) => alertsApi.evaluateAlerts(undefined, dryRun),
    onSuccess: (_data, dryRun) => {
      if (!dryRun) invalidate();
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: alertsApi.bulkDeleteAlerts,
    onSuccess: (_data, ids) => {
      setSelectedRuleIds([]);
      invalidate();
      toast.success(`Đã xoá ${ids.length} alert rule`);
    },
  });

  const ruleRows = (rules ?? []) as any[];
  const filteredRules = query
    ? ruleRows.filter((rule) =>
        [rule.name, rule.scope, rule.triggerType].filter(Boolean).join(" ").toLowerCase().includes(query)
      )
    : ruleRows;

  const historyRows = history as any[];

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-white">Alert Rules</h2>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setHistoryPage(0);
                  setSelectedHistoryIds([]);
                }}
                placeholder="Tìm rule/cảnh báo…"
                aria-label="Tìm kiếm alert rules và history"
                className="w-52 rounded border border-slate-700 bg-slate-900/70 py-1.5 pl-8 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <SelectAllCheckbox
                label="Chọn tất cả alert rules"
                checked={filteredRules.length > 0 && selectedRuleIds.length === filteredRules.length}
                indeterminate={selectedRuleIds.length > 0}
                onChange={(checked) => setSelectedRuleIds(checked ? filteredRules.map((rule) => rule.id) : [])}
              />
              Chọn tất cả
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              loading={resetFlaggedMutation.isPending}
              onClick={() => setConfirmResetAll(true)}
              title="Acknowledge toàn bộ alert history chưa được xử lý"
            >
              <Bell className="h-4 w-4 mr-2" />
              Reset flagged alerts
            </Button>
            <Button
              variant="secondary"
              loading={evaluateMutation.isPending}
              onClick={() => evaluateMutation.mutate(true)}
              title="Xem trước rule nào sẽ fire, không ghi history và không gửi kênh ngoài"
            >
              <Eye className="h-4 w-4 mr-2" />
              Preview
            </Button>
            <Button
              variant="secondary"
              loading={evaluateMutation.isPending}
              onClick={() => evaluateMutation.mutate(false)}
              title="Quét toàn bộ rule active so với điểm mới nhất và gửi cảnh báo"
            >
              <Play className="h-4 w-4 mr-2" />
              Evaluate now
            </Button>
            <Button variant="secondary" onClick={() => setModal({ isOpen: true, mode: "add" })}>
              <Plus className="h-4 w-4 mr-2" />
              Add Rule
            </Button>
          </div>
        </div>

        {resetFlaggedMutation.isError && (
          <AdminError
            message={
              resetFlaggedMutation.error instanceof Error
                ? resetFlaggedMutation.error.message
                : "Không reset được cảnh báo"
            }
          />
        )}
        {resetFlaggedMutation.isSuccess && (
          <p className="text-xs text-green-400">
            Đã đánh dấu xử lý {resetFlaggedMutation.data.processed} cảnh báo.
          </p>
        )}
        {evaluateMutation.data && (
          <div className="bg-slate-800/50 border border-slate-700 rounded p-3 text-xs text-slate-300 mb-3">
            {evaluateMutation.data.dryRun ? "Preview (chưa ghi/gửi): " : "Kết quả quét: "}
            {evaluateMutation.data.rulesEvaluated} rules · {evaluateMutation.data.coinsChecked} coins ·{" "}
            <span className="text-cyan-400 font-medium">{evaluateMutation.data.alertsFired} alert fire</span>
            {!evaluateMutation.data.dryRun && <> · {evaluateMutation.data.alertsDispatched} đã gửi kênh ngoài</>}
            {(evaluateMutation.data.errors ?? []).length > 0 && (
              <span className="text-red-400"> · {evaluateMutation.data.errors.length} lỗi</span>
            )}
            {(evaluateMutation.data.errors ?? []).length > 0 && (
              <ul className="mt-2 space-y-1 text-red-300">
                {(evaluateMutation.data.errors ?? []).slice(0, 5).map((message: string, index: number) => (
                  <li key={`${message}-${index}`}>{message}</li>
                ))}
              </ul>
            )}
            {evaluateMutation.data.dryRun && (evaluateMutation.data.outcomes ?? []).length > 0 && (
              <ul className="mt-2 space-y-1 text-slate-400">
                {(evaluateMutation.data.outcomes ?? [])
                  .filter((outcome: any) => outcome.fired)
                  .slice(0, 10)
                  .map((outcome: any, index: number) => (
                    <li key={`${outcome.ruleId}-${outcome.coinId}-${index}`}>
                      {outcome.ruleName}: {outcome.triggerDetail?.coinSymbol ?? "?"} ·{" "}
                      {outcome.triggerDetail?.value?.toFixed?.(1) ?? outcome.triggerDetail?.value}
                    </li>
                  ))}
              </ul>
            )}
            <span className="block mt-1 text-slate-500">
              Rules cũng được tự động quét sau mỗi lần refresh dữ liệu. Alert fire mỗi coin/rule tối đa 1 lần/ngày.
            </span>
          </div>
        )}

        {rulesLoading ? (
          <AdminLoading label="Đang tải alert rules…" />
        ) : filteredRules.length === 0 ? (
          <p className="text-sm text-slate-500 py-6 text-center">
            {query ? "Không có rule nào khớp tìm kiếm." : "Chưa có alert rule."}
          </p>
        ) : (
          <div className="space-y-2">
            {filteredRules.map((rule: any) => (
              <div key={rule.id} className="bg-slate-800/50 border border-slate-700 rounded p-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Chọn alert rule ${rule.name}`}
                      checked={selectedRuleIds.includes(rule.id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedRuleIds((prev) => (prev.includes(rule.id) ? prev : [...prev, rule.id]));
                        } else {
                          setSelectedRuleIds((prev) => prev.filter((id) => id !== rule.id));
                        }
                      }}
                    />
                    <span className="text-sm font-medium text-white break-words">{rule.name}</span>
                    <span className="ml-2 text-xs text-gray-400">{rule.scope}</span>
                    <span className="ml-2 text-xs text-gray-400">
                      {rule.triggerType} = {rule.triggerValue}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs px-2 py-0.5 rounded ${
                        rule.isActive ? "bg-green-900/50 text-green-400" : "bg-gray-700 text-gray-400"
                      }`}
                    >
                      {rule.isActive ? "Active" : "Inactive"}
                    </span>
                    <button
                      onClick={() => setModal({ isOpen: true, mode: "edit", data: rule })}
                      className="text-xs text-blue-400 hover:text-blue-300"
                      aria-label={`Sửa alert rule ${rule.name}`}
                    >
                      <Edit2 className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setConfirmDelete([rule.id])}
                      disabled={deleteMutation.isPending}
                      className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                      aria-label={`Xoá alert rule ${rule.name}`}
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
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-white">Alert History</h2>
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <SelectAllCheckbox
              label="Chọn tất cả cảnh báo trên trang"
              checked={historyRows.length > 0 && selectedHistoryIds.length === historyRows.length}
              indeterminate={selectedHistoryIds.length > 0}
              onChange={(checked) =>
                setSelectedHistoryIds(checked ? historyRows.map((alert: any) => alert.id) : [])
              }
            />
            Chọn tất cả
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={historyRows.length === 0}
            onClick={() => downloadCsvExport("alerts", { q: debouncedSearch.trim() || undefined })}
          >
            <Download className="h-3.5 w-3.5 mr-1" />
            Xuất CSV
          </Button>
        </div>
        {historyLoading ? (
          <AdminLoading label="Đang tải alert history…" />
        ) : historyRows.length === 0 ? (
          <p className="text-sm text-slate-500 py-6 text-center">
            {query ? "Không có cảnh báo nào khớp tìm kiếm." : "Chưa có alert history."}
          </p>
        ) : (
          <div className="space-y-2">
            {historyRows.map((alert: any) => (
              <div key={alert.id} className="bg-slate-800/50 border border-slate-700 rounded p-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Chọn cảnh báo ${alert.ruleName}`}
                      checked={selectedHistoryIds.includes(alert.id)}
                      onChange={(event) => {
                        setSelectedHistoryIds((prev) =>
                          event.target.checked
                            ? prev.includes(alert.id) ? prev : [...prev, alert.id]
                            : prev.filter((id) => id !== alert.id)
                        );
                      }}
                    />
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
                        onClick={() => acknowledgeMutation.mutate(alert.id)}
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
                      {typeof alert.triggerDetail.value === "number" &&
                      typeof alert.triggerDetail.threshold === "number"
                        ? ` · ${alert.triggerDetail.value.toFixed(1)} (ngưỡng ${alert.triggerDetail.threshold})`
                        : ""}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="mt-2 flex items-center justify-between px-1 py-2 text-xs text-slate-400">
          <span>Trang {historyPage + 1} · {historyTotal} cảnh báo</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={historyPage === 0}
              onClick={() => {
                setSelectedHistoryIds([]);
                setHistoryPage((p) => Math.max(0, p - 1));
              }}
            >
              Trước
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={(historyPage + 1) * historyPageSize >= historyTotal}
              onClick={() => {
                setSelectedHistoryIds([]);
                setHistoryPage((p) => p + 1);
              }}
            >
              Sau
            </Button>
          </div>
        </div>
      </div>

      <BulkActionBar
        selectedCount={selectedRuleIds.length}
        actions={[
          {
            label: "Xoá alert rules đã chọn",
            variant: "danger",
            onClick: () => setConfirmDelete(selectedRuleIds),
            loading: bulkDeleteMutation.isPending,
          },
        ]}
        onClear={() => setSelectedRuleIds([])}
        result={bulkDeleteMutation.data}
      />

      <BulkActionBar
        selectedCount={selectedHistoryIds.length}
        actions={[
          {
            label: "Acknowledge cảnh báo đã chọn",
            variant: "primary",
            onClick: () => resetFlaggedMutation.mutate(selectedHistoryIds),
            loading: resetFlaggedMutation.isPending,
          },
        ]}
        onClear={() => setSelectedHistoryIds([])}
        result={undefined}
      />

      <ConfirmDialog
        open={confirmDelete !== null}
        title={confirmDelete && confirmDelete.length > 1 ? `Xoá ${confirmDelete.length} alert rule?` : "Xoá alert rule?"}
        description="Rule sẽ bị xoá khỏi danh sách. Hành động này không thể hoàn tác."
        confirmLabel="Xoá"
        busy={deleteMutation.isPending || bulkDeleteMutation.isPending}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          const ids = confirmDelete ?? [];
          setConfirmDelete(null);
          if (ids.length === 1) deleteMutation.mutate(ids[0]);
          else bulkDeleteMutation.mutate(ids);
        }}
      />

      <ConfirmDialog
        open={confirmResetAll}
        title="Đánh dấu đã xử lý toàn bộ cảnh báo chưa ack?"
        description="Tất cả alert history chưa acknowledge sẽ được ghi nhận là đã xử lý."
        confirmLabel="Đánh dấu đã xử lý"
        busy={resetFlaggedMutation.isPending}
        onCancel={() => setConfirmResetAll(false)}
        onConfirm={() => {
          setConfirmResetAll(false);
          resetFlaggedMutation.mutate(undefined);
        }}
      />

      {modal.isOpen && (
        <AlertRuleModal
          isOpen={modal.isOpen}
          mode={modal.mode}
          data={modal.data}
          onClose={() => setModal({ isOpen: false, mode: "add" })}
          onCreate={async (data) => await createMutation.mutateAsync(data)}
          onUpdate={async (id, data) => await updateMutation.mutateAsync({ id, data })}
        />
      )}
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

  useModalA11y(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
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
