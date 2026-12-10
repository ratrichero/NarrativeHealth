export type CsvColumn = { key: string; label: string };

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "object" ? JSON.stringify(value) : String(value);
  // CSV injection: Excel/Sheets execute cells starting with these characters.
  // Prefix with an apostrophe so the value stays text.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** CSV có BOM để Excel nhận đúng UTF-8 (tên tiếng Việt không bị lỗi font). */
export function toCsv(rows: Record<string, unknown>[], columns: CsvColumn[]): string {
  const header = columns.map((column) => cell(column.label)).join(",");
  const body = rows.map((row) => columns.map((column) => cell(row[column.key])).join(","));
  return `\uFEFF${[header, ...body].join("\r\n")}\r\n`;
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function csvFilename(prefix: string, page: number): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${prefix}-${stamp}-p${page + 1}.csv`;
}

/** Download the full filtered export from the server (not just the current page). */
export async function downloadCsvExport(
  type: "audit" | "events" | "narratives" | "coins" | "alerts",
  params: Record<string, string | undefined>,
  filename?: string
) {
  const url = new URL("/api/admin/export", window.location.origin);
  url.searchParams.set("type", type);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  const response = await fetch(url.toString());
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? "Export failed");
  }
  const csv = await response.text();
  downloadCsv(filename ?? `${type}-${new Date().toISOString().slice(0, 10)}.csv`, csv);
}
