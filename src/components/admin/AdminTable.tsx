"use client";

import { useState } from "react";
import {
  useLegacyTable as useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
} from "@tanstack/react-table/legacy";
import { flexRender } from "@tanstack/react-table";
import { Search } from "lucide-react";

export interface AdminTableProps<T> {
  data: T[];
  columns: any[];
  getRowId: (row: T) => string;
  searchableFields?: (keyof T)[];
  pageSizeOptions?: number[];
  onSelectionChange?: (ids: string[]) => void;
}

export function AdminTable<T extends object>({
  data,
  columns,
  getRowId,
  searchableFields,
  pageSizeOptions = [10, 20, 50],
  onSelectionChange,
}: AdminTableProps<T>) {
  const [sorting, setSorting] = useState<any[]>([]);
  const [columnFilters, setColumnFilters] = useState<any[]>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: pageSizeOptions[1] ?? 20 });
  const [rowSelection, setRowSelection] = useState<any>({});

  const table = useReactTable({
    data,
    columns,
    state: { sorting, columnFilters, globalFilter, pagination, rowSelection },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onPaginationChange: setPagination,
    onRowSelectionChange: (updater: any) => {
      const next = typeof updater === "function" ? updater(rowSelection) : updater;
      setRowSelection(next);
      if (onSelectionChange) {
        const ids = Object.keys(next).filter((k) => next[k]);
        onSelectionChange(ids);
      }
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: (row: any, _columnId: any, filterValue: any) => {
      const search = String(filterValue ?? "").toLowerCase();
      if (!search) return true;
      const fields = searchableFields ?? (Object.keys(row.original) as (keyof T)[]);
      return fields.some((f) => String((row.original as any)[f] ?? "").toLowerCase().includes(search));
    },
    getRowId: (row: any) => getRowId(row),
    enableRowSelection: true,
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder="Tìm kiếm..."
            className="w-full rounded-md border border-slate-700 bg-slate-800 py-2 pl-9 pr-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
          />
        </div>
        <select
          value={pagination.pageSize}
          onChange={(e) => setPagination({ pageIndex: 0, pageSize: Number(e.target.value) })}
          className="rounded-md border border-slate-700 bg-slate-800 px-2 py-2 text-sm text-white"
        >
          {pageSizeOptions.map((s) => (
            <option key={s} value={s}>
              {s}/trang
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-800">
        <table className="w-full min-w-[640px]">
          <thead>
            {table.getHeaderGroups().map((headerGroup: any) => (
              <tr key={headerGroup.id} className="border-b border-slate-800">
                {headerGroup.headers.map((header: any) => (
                  <th key={header.id} className="px-4 py-3 text-left text-xs font-medium uppercase text-slate-500">
                    <div className="flex flex-col gap-1">
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className="flex items-center gap-1"
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? " ↑" : header.column.getIsSorted() === "desc" ? " ↓" : ""}
                      </button>
                      {header.column.getCanFilter() && (
                        <input
                          value={(header.column.getFilterValue() as string) ?? ""}
                          onChange={(e) => header.column.setFilterValue(e.target.value)}
                          placeholder="Lọc..."
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white"
                        />
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="py-8 text-center text-slate-500">
                  Không có kết quả. Thử từ khóa khác.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row: any) => (
                <tr key={row.id} className="border-b border-slate-800/50">
                  {row.getVisibleCells().map((cell: any) => (
                    <td key={cell.id} className="px-4 py-3">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>
          Trang {table.getState().pagination.pageIndex + 1} / {table.getPageCount() || 1}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            aria-label="Trang trước"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
            className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
          >
            Trước
          </button>
          <button
            type="button"
            aria-label="Trang sau"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
            className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40"
          >
            Sau
          </button>
        </div>
      </div>
    </div>
  );
}
