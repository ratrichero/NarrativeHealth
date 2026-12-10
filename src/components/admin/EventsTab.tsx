"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/Card";
import { BulkActionBar } from "@/components/admin/BulkActionBar";
import { Plus, Edit2, Trash2, RefreshCw, X, Search, Download } from "lucide-react";
import * as eventsApi from "@/lib/admin/events-api";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { useModalA11y } from "@/lib/hooks/use-modal-a11y";
import { SelectAllCheckbox } from "@/components/admin/SelectAllCheckbox";
import { downloadCsvExport } from "@/lib/admin/csv";
import { toast } from "@/components/ui/Toast";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";

export function EventsTab() {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedEventIds, setSelectedEventIds] = useState<number[]>([]);
  // ADMIN-PANEL-REORG: bộ lọc tab Events (risk level / event type / trạng thái).
  const [eventRiskFilter, setEventRiskFilter] = useState<string>("all");
  const [eventTypeFilter, setEventTypeFilter] = useState<string>("all");
  const [eventStatusFilter, setEventStatusFilter] = useState<"all" | "active" | "expired">("active");
  const [eventPage, setEventPage] = useState(0);
  const eventPageSize = 50;
  const [eventModal, setEventModal] = useState<{ isOpen: boolean; mode: "add" | "edit"; data?: any }>({ isOpen: false, mode: "add" });
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState<{ id: number; label: string } | null>(null);
  const debouncedSearch = useDebouncedValue(searchQuery, 300);

  const { data: eventTypes = [] } = useQuery({
    queryKey: ["admin", "event-types"],
    queryFn: eventsApi.fetchEventTypes,
  });

  const { data: eventsResult, isLoading: eventsLoading } = useQuery({
    queryKey: ["admin", "events", eventPage, eventStatusFilter, eventRiskFilter, eventTypeFilter, debouncedSearch],
    queryFn: () =>
      eventsApi.fetchEvents({
        status: eventStatusFilter === "all" ? "all" : eventStatusFilter,
        riskLevel: eventRiskFilter,
        eventType: eventTypeFilter,
        q: debouncedSearch.trim() || undefined,
        limit: eventPageSize,
        offset: eventPage * eventPageSize,
      }),
  });
  const events = eventsResult?.items;
  const eventsTotal = eventsResult?.total ?? 0;

  const createEventMutation = useMutation({
    mutationFn: eventsApi.createEvent,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
      setEventModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu event");
    },
  });

  const updateEventMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => eventsApi.updateEvent(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
      setEventModal({ isOpen: false, mode: "add" });
      toast.success("Đã lưu event");
    },
  });

  const deactivateEventMutation = useMutation({
    mutationFn: eventsApi.deactivateEvent,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
      toast.success("Đã tạm ẩn event");
    },
  });

  const restoreEventMutation = useMutation({
    mutationFn: eventsApi.restoreEvent,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
      toast.success("Đã khôi phục event");
    },
  });

  const bulkDeleteEventsMutation = useMutation({
    mutationFn: eventsApi.bulkDeleteEvents,
    onSuccess: (_data, ids) => {
      setSelectedEventIds([]);
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "audit-log"] });
      toast.success(`Đã tạm ẩn ${ids.length} event`);
    },
  });

  const syncUnlocksMutation = useMutation({
    mutationFn: eventsApi.syncTokenUnlocks,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "events"] });
    },
  });

  return (
    <div>
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-white">Event Risks</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setEventPage(0);
              }}
              placeholder="Tìm event…"
              aria-label="Tìm kiếm events"
              className="w-48 rounded border border-slate-700 bg-slate-900/70 py-1.5 pl-8 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            />
          </div>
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
          <Button
            variant="secondary"
            size="sm"
            disabled={!events || events.length === 0}
            onClick={() =>
              downloadCsvExport("events", {
                status: eventStatusFilter,
                riskLevel: eventRiskFilter,
                eventType: eventTypeFilter,
                q: debouncedSearch.trim() || undefined,
              })
            }
            title="Xuất trang hiện tại ra CSV (mở được bằng Excel)"
          >
            <Download className="h-3.5 w-3.5 mr-1" />
            Xuất CSV
          </Button>
          <Button
            variant="secondary"
            onClick={() => setEventModal({ isOpen: true, mode: "add" })}
          >
            <Plus className="h-4 w-4 mr-2" />
            Add Event
          </Button>
        </div>
      </div>

      {eventsLoading ? (
        <div className="py-12 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={eventStatusFilter}
              onChange={(e) => {
                setEventStatusFilter(e.target.value as "all" | "active" | "expired");
                setEventPage(0);
              }}
              className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
            >
              <option value="active">Còn hiệu lực</option>
              <option value="expired">Đã hết hạn</option>
              <option value="all">Tất cả trạng thái</option>
            </select>
            <select
              value={eventRiskFilter}
              onChange={(e) => {
                setEventRiskFilter(e.target.value);
                setEventPage(0);
              }}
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
              onChange={(e) => {
                setEventTypeFilter(e.target.value);
                setEventPage(0);
              }}
              className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
            >
              <option value="all">Mọi event type</option>
              {eventTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <SelectAllCheckbox
                label="Chọn tất cả events"
                checked={Array.isArray(events) && events.length > 0 && selectedEventIds.length === events.length}
                indeterminate={selectedEventIds.length > 0}
                onChange={(checked) => {
                  setSelectedEventIds(checked ? (events || []).map((ev: any) => ev.id) : []);
                }}
              />
              Chọn tất cả
            </label>
          </div>

          {(() => {
            const today = new Date().toISOString().slice(0, 10);
            if (!events || events.length === 0) {
              return <p className="text-slate-500 text-center py-8">No event risks found.</p>;
            }
            return (
              <>
                <div className="space-y-2">
                  {events.map((event: any) => {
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
                              aria-label={`Sửa event ${event.title}`}
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                            {event.isActive === false ? (
                              <button
                                onClick={() => restoreEventMutation.mutate(event.id)}
                                className="text-xs text-emerald-400 hover:text-emerald-300"
                                aria-label={`Khôi phục event ${event.title}`}
                                title="Khôi phục event"
                              >
                                <RefreshCw className="h-4 w-4" />
                              </button>
                            ) : (
                              <button
                                onClick={() => setConfirmSingle({ id: event.id, label: event.title })}
                                className="text-xs text-red-400 hover:text-red-300"
                                aria-label={`Tạm ẩn event ${event.title}`}
                                title="Tạm ẩn (soft delete)"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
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

      <BulkActionBar
        selectedCount={selectedEventIds.length}
        actions={[
          {
            label: "Tạm ẩn events đã chọn",
            variant: "danger",
            onClick: () => setConfirmBulk(true),
            loading: bulkDeleteEventsMutation.isPending,
          },
        ]}
        onClear={() => setSelectedEventIds([])}
        result={bulkDeleteEventsMutation.data}
      />

      <ConfirmDialog
        open={confirmSingle !== null}
        title={`Tạm ẩn event “${confirmSingle?.label ?? ""}”?`}
        description="Event sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        busy={deactivateEventMutation.isPending}
        onCancel={() => setConfirmSingle(null)}
        onConfirm={() => {
          const id = confirmSingle?.id;
          setConfirmSingle(null);
          if (id) deactivateEventMutation.mutate(id);
        }}
      />

      <ConfirmDialog
        open={confirmBulk}
        title={`Tạm ẩn ${selectedEventIds.length} event?`}
        description="Event sẽ bị soft-delete và có thể khôi phục sau."
        confirmLabel="Tạm ẩn"
        typedConfirm={selectedEventIds.length > 20 ? String(selectedEventIds.length) : undefined}
        busy={bulkDeleteEventsMutation.isPending}
        onCancel={() => setConfirmBulk(false)}
        onConfirm={() => {
          setConfirmBulk(false);
          bulkDeleteEventsMutation.mutate(selectedEventIds);
        }}
      />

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

  useModalA11y(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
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
