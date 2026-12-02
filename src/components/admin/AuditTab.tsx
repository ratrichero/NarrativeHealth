"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Download } from "lucide-react";
import { csvFilename, downloadCsv, toCsv } from "@/lib/admin/csv";
import * as auditApi from "@/lib/admin/audit-api";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";

const PAGE_SIZE = 50;

export function AuditTab() {
  const [query, setQuery] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [page, setPage] = useState(0);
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
          placeholder="Tìm action/entity/actor..."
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
          onClick={() => {
            const columns = [
              { key: "createdAt", label: "Time" },
              { key: "actor", label: "Actor" },
              { key: "action", label: "Action" },
              { key: "entityType", label: "Entity type" },
              { key: "entityId", label: "Entity ID" },
              { key: "detail", label: "Detail" },
            ];
            downloadCsv(csvFilename("audit-log", page), toCsv(rows, columns));
          }}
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
          <table className="w-full min-w-[860px]">
            <thead>
              <tr className="border-b border-slate-800">
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-6">Time</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Actor</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Action</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Entity</th>
                <th className="text-left text-xs font-medium text-slate-500 uppercase py-3 px-4">Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row: any) => (
                <tr key={row.id} className="border-b border-slate-800/50">
                  <td className="py-3 px-6 text-slate-400 text-sm">{new Date(row.createdAt).toLocaleString()}</td>
                  <td className="py-3 px-4 text-slate-300 text-sm">{row.actor || "—"}</td>
                  <td className="py-3 px-4 text-white">{row.action}</td>
                  <td className="py-3 px-4 text-slate-400">
                    {row.entityType}
                    {row.entityId ? ` #${row.entityId}` : ""}
                  </td>
                  <td className="py-3 px-4 text-slate-400 text-sm break-all">{JSON.stringify(row.detail || {})}</td>
                </tr>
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
