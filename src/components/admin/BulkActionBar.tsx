"use client";

import { Button } from "@/components/ui/Button";

export interface BulkAction {
  label: string;
  variant?: "primary" | "danger" | "secondary";
  onClick: () => void;
  loading?: boolean;
}

export interface BulkResultSummary {
  processed?: number;
  succeeded?: number;
  failed?: number;
  errors?: { id?: number; message?: string }[];
}

export function BulkActionBar({
  selectedCount,
  actions,
  onClear,
  result,
}: {
  selectedCount: number;
  actions: BulkAction[];
  onClear: () => void;
  result?: BulkResultSummary | null;
}) {
  if (selectedCount === 0) return null;

  return (
    <div
      role="toolbar"
      aria-label="Hành động hàng loạt"
      className="sticky bottom-4 z-20 mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-3 shadow-xl backdrop-blur"
    >
      <span className="text-sm text-slate-300">
        Đã chọn <strong className="text-white">{selectedCount}</strong> mục
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => (
          <Button
            key={action.label}
            size="sm"
            variant={action.variant === "danger" ? "danger" : action.variant === "secondary" ? "secondary" : "primary"}
            onClick={action.onClick}
            loading={action.loading}
          >
            {action.label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={onClear}>
          Bỏ chọn
        </Button>
      </div>
      {result && (
        <div className="basis-full text-xs text-slate-300">
          Đã xử lý {result.processed ?? 0}: thành công {result.succeeded ?? 0}, thất bại {result.failed ?? 0}
          {result.errors && result.errors.length > 0
            ? ` — ${result.errors.map((e) => `${e.id ?? "?"}: ${e.message ?? "lỗi"}`).join("; ")}`
            : ""}
        </div>
      )}
    </div>
  );
}
