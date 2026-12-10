import { describe, expect, it } from "@jest/globals";
import { csvFilename, toCsv } from "../csv";

describe("toCsv", () => {
  it("writes a BOM-prefixed header with CRLF line endings", () => {
    const csv = toCsv([], [{ key: "id", label: "ID" }]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toBe('\uFEFF"ID"\r\n');
  });

  it("quotes text and doubles embedded quotes", () => {
    const csv = toCsv(
      [{ name: 'He said "hi"', empty: null, n: 0 }],
      [
        { key: "name", label: "Name" },
        { key: "empty", label: "Empty" },
        { key: "n", label: "N" },
      ]
    );
    expect(csv).toContain('"He said ""hi"""');
    expect(csv).toContain('""'); // null → ô rỗng
    expect(csv).toContain('"0"');
  });

  it("serialises arrays and objects instead of [object Object]", () => {
    const csv = toCsv([{ tags: ["a", "b"], detail: { ok: true } }], [
      { key: "tags", label: "Tags" },
      { key: "detail", label: "Detail" },
    ]);
    expect(csv).toContain("a");
    expect(csv).toContain('""ok"":true');
    expect(csv).not.toContain("[object Object]");
  });

  it("neutralises spreadsheet formula injection", () => {
    const csv = toCsv(
      [{ a: "=HYPERLINK(\"http://evil\")", b: "+1", c: "-2", d: "@cmd" }],
      [
        { key: "a", label: "A" },
        { key: "b", label: "B" },
        { key: "c", label: "C" },
        { key: "d", label: "D" },
      ]
    );
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+1");
    expect(csv).toContain("'-2");
    expect(csv).toContain("'@cmd");
  });

  it("builds a dated, page-suffixed filename", () => {
    expect(csvFilename("events", 2)).toMatch(/^events-\d{4}-\d{2}-\d{2}-p3\.csv$/);
  });
});
