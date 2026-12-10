"use client";

import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Download } from "lucide-react";
import { downloadCsvExport } from "@/lib/admin/csv";
import * as auditApi from "@/lib/admin/audit-api";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";

const PAGE_SIZE = 50;

const TAB_BY_ENTITY: Record<string, string> = {
  coin: "coins",
  narrative: "narratives",
  event: "events",
  alert_rule: "alerts",
  alert_history: "alerts",
};

function entityHref(row: any): string {
  const tab = TAB_BY_ENTITY[row.entityType];
  return tab ? `/admin?tab=${tab}` : "/admin";
}

function AuditDetail({ detail }: { detail: unknown }) {
  if (!detail || typeof detail !== "object") return <span>—</span>;
  const value = detail as Record<string, unknown>;
  const before = value.before ?? value.old ?? value.from;
  const after = value.after ?? value.new ?? value.to;
  if (before !== undefined || after !== undefined) {
    return (
      <div className="grid gap-2 md:grid-cols-2">
        <pre className="overflow-auto rounded bg-red-500/5 p-2 text-red-300">
          {JSON.stringify(before ?? {}, null, 2)}
        </pre>
        <pre className="overflow-auto rounded bg-green-500/5 p-2 text-green-300">
          {JSON.stringify(after ?? {}, null, 2)}
        </pre>
      </div>
    );
  }
  return <pre className="overflow-auto rounded bg-slate-950/60 p-2">{JSON.stringify(value, null, 2)}</pre>;
}

export function AuditTab() {
  const [query, setQuery] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const debouncedQuery = useDebouncedValue(query, 300);

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "audit-log", entityType, action, actor, debouncedQuery, page],
    queryFn: () =>
      auditApi.fetchAuditLog({
        entityType: entityType.trim() || undefined,
        action: action.trim() || undefined,
        actor: actor.trim() || undefined,
        q: debouncedQuery.trim() || undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
  });

  const rows = data?.items ?? [];
  const total = data?.total ?? 0;

  const reset = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setPage(0);
  };

  return (
    <div>
      <div className="p-4 border-b border-slate-800 flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold text-white">Audit Log</h3>
        <input
          type="text"
          placeholder="Tìm action/entity/actor/request ID..."
          value={query}
          onChange={(e) => reset(setQuery)(e.target.value)}
          aria-label="Tìm trong audit log"
          className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
        />
        <input
          type="text"
          placeholder="entityType (narrative, coin, event, alert_rule)"
          value={entityType}
          onChange={(e) => reset(setEntityType)(e.target.value)}
          aria-label="Lọc theo entity type"
          className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
        />
        <input
          type="text"
          placeholder="action (bulk_soft_delete, ...)"
          value={action}
          onChange={(e) => reset(setAction)(e.target.value)}
          aria-label="Lọc theo action"
          className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
        />
        <input
          type="text"
          placeholder="actor (username)"
          value={actor}
          onChange={(e) => reset(setActor)(e.target.value)}
          aria-label="Lọc theo người thao tác"
          className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
        />
        <span className="text-xs text-slate-500">{total} bản ghi</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsvExport("audit", {
              q: debouncedQuery.trim() || undefined,
              entityType: entityType.trim() || undefined,
              action: action.trim() || undefined,
              actor: actor.trim() || undefined,
            })
          }
        >
          <Download className="h-3.5 w-3.5 mr-1" />
          Xuất CSV
        </Button>
      </div>

      {isLoading ? (
        <div className="py-12 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-500 mx-auto" />
        </div>
      ) : rows.length === 0 ? (
        <div className="py-12 text-center text-slate-500">No audit events yet.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px]">
            <thead>
              <tr className="border-b border-slate-800">
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">Time</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Actor</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Action</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Request ID</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Entity</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row: any) => (
                <Fragment key={row.id}>
                  <tr className="border-b border-slate-800/50">
                    <td className="py-3 px-6 text-slate-400 text-sm">{new Date(row.createdAt).toLocaleString()}</td>
                    <td className="py-3 px-4 text-slate-300 text-sm">{row.actor || "—"}</td>
                    <td className="py-3 px-4 text-white">{row.action}</td>
                    <td className="py-3 px-4 text-slate-400 text-xs font-mono" title={row.requestId ?? undefined}>
                      {row.requestId ? `${String(row.requestId).slice(0, 12)}…` : "—"}
                    </td>
                    <td className="py-3 px-4 text-slate-400">
                      <a
                        href={entityHref(row)}
                        className="text-cyan-400 hover:text-cyan-300"
                        title="Mở tab quản trị tương ứng"
                      >
                        {row.entityType}{row.entityId ? ` #${row.entityId}` : ""}
                      </a>
                    </td>
                    <td className="py-3 px-4 text-slate-400 text-sm break-all">
                      <button
                        type="button"
                        className="text-left text-cyan-400 hover:text-cyan-300"
                        onClick={() => setExpandedId(expandedId === row.id ? null : row.id)}
                        aria-expanded={expandedId === row.id}
                      >
                        {expandedId === row.id ? "Ẩn" : "Xem"}
                      </button>
                    </td>
                  </tr>
                  {expandedId === row.id && (
                    <tr className="border-b border-slate-800/50 bg-slate-900/60">
                      <td colSpan={6} className="px-6 py-3 text-xs text-slate-300">
                        <AuditDetail detail={row.detail} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-400">
        <span>
          Trang {page + 1} · {total} bản ghi
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
            Trước
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={(page + 1) * PAGE_SIZE >= total}
            onClick={() => setPage((p) => p + 1)}
          >
            Sau
          </Button>
        </div>
      </div>
    </div>
  );
}
