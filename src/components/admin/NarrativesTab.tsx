"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { BulkActionBar } from "@/components/admin/BulkActionBar";
import { SelectAllCheckbox } from "@/components/admin/SelectAllCheckbox";
import { toast } from "@/components/ui/Toast";
import { downloadCsvExport } from "@/lib/admin/csv";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { useModalState } from "@/lib/hooks/use-modal-state";
import { Check, AlertCircle, Download, Edit2, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import * as narrativesApi from "@/lib/admin/narratives-api";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";

export function NarrativesTab() {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState<{ id: number; label: string } | null>(null);
  const [confirmRefresh, setConfirmRefresh] = useState<{ id: number; label: string } | null>(null);
  const { modal, setModal } = useModalState();
  const debouncedSearch = useDebouncedValue(searchQuery, 300);

  const { data: narrativesResult, isLoading } = useQuery({
    queryKey: ["admin", "narratives", page, debouncedSearch],
    queryFn: () =>
      narrativesApi.fetchNarratives({
        limit: pageSize,
        offset: page * pageSize,
        q: debouncedSearch.trim() || undefined,
      }),
  });
  const rows = (narrativesResult?.items ?? []) as any[];
  const total = narrativesResult?.total ?? 0;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "narratives"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
  };

  const createMutation = useMutation({
    mutationFn: narrativesApi.createNarrative,
    onSuccess: () => {
      invalidate();
      setModal({ isOpen: false, mode: "add" });
      toast.success("Đã tạo narrative");
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => narrativesApi.updateNarrative(id, data),
    onSuccess: () => {
      invalidate();
      setModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu narrative");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: narrativesApi.deleteNarrative,
    onSuccess: () => {
      invalidate();
      toast.success("Đã tạm ẩn narrative");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: narrativesApi.restoreNarrative,
    onSuccess: () => {
      invalidate();
      toast.success("Đã khôi phục narrative");
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: narrativesApi.bulkDeleteNarratives,
    onSuccess: (_data, ids) => {
      setSelectedIds([]);
      invalidate();
      toast.success(`Đã tạm ẩn ${ids.length} narrative`);
    },
  });

  const refreshMutation = useMutation({
    mutationFn: narrativesApi.refreshNarrativeData,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "logs"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  const filtered = rows;

  return (
    <div>
      <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-white">Narratives</h3>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(0);
              }}
              placeholder="Tìm narrative…"
              aria-label="Tìm kiếm narratives"
              className="w-48 rounded border border-slate-700 bg-slate-900/70 py-1.5 pl-8 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={filtered.length === 0}
            onClick={() =>
              downloadCsvExport("narratives", { q: debouncedSearch.trim() || undefined })
            }
            title="Xuất danh sách đang xem ra CSV"
          >
            <Download className="h-3.5 w-3.5 mr-1" />
            Xuất CSV
          </Button>
          <Button size="sm" onClick={() => setModal({ isOpen: true, mode: "add" })}>
            <Plus className="h-4 w-4 mr-2" />
            Add Narrative
          </Button>
        </div>
      </div>

      {refreshMutation.isSuccess && (
        <div className="mx-4 mt-4 bg-green-500/10 border border-green-500/20 rounded-lg p-3 flex items-center gap-3">
          <Check className="h-5 w-5 text-green-500" />
          <span className="text-green-400 text-sm">
            {refreshMutation.data.message} ({refreshMutation.data.coinsProcessed}/{refreshMutation.data.totalCoins} coins)
          </span>
        </div>
      )}
      {refreshMutation.isError && (
        <div className="mx-4 mt-4 bg-red-500/10 border border-red-500/20 rounded-lg p-3 flex items-center gap-3">
          <AlertCircle className="h-5 w-5 text-red-500" />
          <span className="text-red-400 text-sm">
            {(refreshMutation.error as Error)?.message}
          </span>
        </div>
      )}

      {isLoading ? (
        <div className="py-12 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : rows.length === 0 ? (
        <div className="py-12 text-center text-slate-500">
          No narratives found. Click &quot;Add Narrative&quot; to create one.
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-12 text-center text-slate-500">Không có narrative nào khớp tìm kiếm.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-800">
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4 w-10">
                  <SelectAllCheckbox
                    label="Chọn tất cả narratives"
                    checked={filtered.length > 0 && selectedIds.length === filtered.length}
                    indeterminate={selectedIds.length > 0}
                    onChange={(checked) => setSelectedIds(checked ? filtered.map((row) => row.id) : [])}
                  />
                </th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6 whitespace-nowrap">Name</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Description</th>
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">Coins</th>
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">Status</th>
                <th className="text-center text-xs font-medium text-slate-500 uppercase py-3 px-4">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((narrative: any) => (
                <tr key={narrative.id} className="border-b border-slate-800/50">
                  <td className="py-3 px-4 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Chọn narrative ${narrative.name}`}
                      checked={selectedIds.includes(narrative.id)}
                      onChange={(e) => {
                        setSelectedIds((prev) =>
                          e.target.checked
                            ? prev.includes(narrative.id) ? prev : [...prev, narrative.id]
                            : prev.filter((id) => id !== narrative.id)
                        );
                      }}
                    />
                  </td>
                  <td className="py-3 px-6 font-medium text-white">{narrative.name}</td>
                  <td className="py-3 px-4 text-slate-400 text-sm">{narrative.description || "-"}</td>
                  <td className="py-3 px-4 text-center">{narrative.coinCount}</td>
                  <td className="py-3 px-4 text-center">
                    <Badge variant={narrative.isActive ? "success" : "neutral"}>
                      {narrative.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </td>
                  <td className="py-3 px-4 text-center">
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Sửa narrative ${narrative.name}`}
                        onClick={() => setModal({ isOpen: true, mode: "edit", data: narrative })}
                      >
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmRefresh({ id: narrative.id, label: narrative.name })}
                        loading={refreshMutation.isPending}
                        title="Refresh data for this narrative"
                      >
                        <RefreshCw className="h-4 w-4 text-cyan-400" />
                      </Button>
                      {narrative.isActive ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmSingle({ id: narrative.id, label: narrative.name })}
                          loading={deleteMutation.isPending}
                          title="Soft-delete (deactivate)"
                        >
                          <Trash2 className="h-4 w-4 text-red-400" />
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => restoreMutation.mutate(narrative.id)}
                          loading={restoreMutation.isPending}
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

      <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-400">
        <span>Trang {page + 1} · {total} narratives</span>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
            Trước
          </Button>
          <Button size="sm" variant="secondary" disabled={(page + 1) * pageSize >= total} onClick={() => setPage((p) => p + 1)}>
            Sau
          </Button>
        </div>
      </div>

      <BulkActionBar
        selectedCount={selectedIds.length}
        actions={[
          {
            label: "Tạm ẩn narratives đã chọn",
            variant: "danger",
            onClick: () => setConfirmBulk(true),
            loading: bulkDeleteMutation.isPending,
          },
        ]}
        onClear={() => setSelectedIds([])}
        result={bulkDeleteMutation.data}
      />

      <ConfirmDialog
        open={confirmRefresh !== null}
        title={`Refresh data cho narrative ${confirmRefresh?.label ?? ""}?`}
        description="Refresh sẽ chạy lại dữ liệu cho toàn bộ coin thuộc narrative này."
        confirmLabel="Refresh"
        busy={refreshMutation.isPending}
        onCancel={() => setConfirmRefresh(null)}
        onConfirm={() => {
          const id = confirmRefresh?.id;
          setConfirmRefresh(null);
          if (id) refreshMutation.mutate(id);
        }}
      />

      <ConfirmDialog
        open={confirmSingle !== null}
        title={`Tạm ẩn narrative ${confirmSingle?.label ?? ""}?`}
        description="Narrative sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        busy={deleteMutation.isPending}
        onCancel={() => setConfirmSingle(null)}
        onConfirm={() => {
          const id = confirmSingle?.id;
          setConfirmSingle(null);
          if (id) deleteMutation.mutate(id);
        }}
      />

      <ConfirmDialog
        open={confirmBulk}
        title={`Tạm ẩn ${selectedIds.length} narrative?`}
        description="Narrative sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        typedConfirm={selectedIds.length > 20 ? String(selectedIds.length) : undefined}
        busy={bulkDeleteMutation.isPending}
        onCancel={() => setConfirmBulk(false)}
        onConfirm={() => {
          setConfirmBulk(false);
          bulkDeleteMutation.mutate(selectedIds);
        }}
      />

      {modal.isOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-lg p-4 sm:p-6 w-full max-w-md border border-slate-800 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-white">
                {modal.mode === "add" ? "Add Narrative" : "Edit Narrative"}
              </h2>
              <Button variant="ghost" size="sm" onClick={() => setModal({ isOpen: false, mode: "add" })}>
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
                  isActive: modal.mode === "edit" ? formData.get("isActive") === "on" : true,
                };
                if (modal.mode === "add") {
                  createMutation.mutate(data);
                } else {
                  updateMutation.mutate({ id: modal.data!.id, data });
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Name</label>
                <input
                  name="name"
                  defaultValue={modal.data?.name}
                  required
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-400 mb-1">Description</label>
                <textarea
                  name="description"
                  defaultValue={modal.data?.description || ""}
                  rows={3}
                  className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
              {modal.mode === "edit" && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="isActive"
                    id="narrativeIsActive"
                    defaultChecked={modal.data?.isActive}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                  />
                  <label htmlFor="narrativeIsActive" className="text-sm text-slate-400">Active</label>
                </div>
              )}
              <div className="flex gap-3 justify-end">
                <Button type="button" variant="secondary" onClick={() => setModal({ isOpen: false, mode: "add" })}>
                  Cancel
                </Button>
                <Button type="submit" loading={createMutation.isPending || updateMutation.isPending}>
                  {modal.mode === "add" ? "Create" : "Update"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
