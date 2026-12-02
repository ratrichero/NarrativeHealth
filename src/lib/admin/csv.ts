export type CsvColumn = { key: string; label: string };

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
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
