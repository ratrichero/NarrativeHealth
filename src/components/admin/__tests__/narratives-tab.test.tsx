/** @jest-environment jsdom */

/**
 * UI behaviour for the Narratives tab: server-side pagination/search and CSV
 * export through /api/admin/export (not just the rows already loaded).
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { NarrativesTab } from "../NarrativesTab";

type FetchCall = { url: string; init?: RequestInit };
let calls: FetchCall[] = [];
let downloads: string[] = [];

function response(data: unknown, total?: number) {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "x-total-count" && total !== undefined ? String(total) : null,
    },
    json: async () => data,
    text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
  } as unknown as Response;
}

function narrative(id: number) {
  return {
    id,
    name: `Narrative ${id}`,
    description: `Mô tả ${id}`,
    isActive: true,
    createdAt: "2026-12-03T00:00:00.000Z",
    coinCount: 0,
  };
}

function installFetch() {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push({ url });

    if (url.includes("/api/admin/narratives")) {
      const parsed = new URL(url, "http://localhost");
      const q = parsed.searchParams.get("q") ?? "";
      const offset = Number(parsed.searchParams.get("offset") ?? 0);
      const total = q ? 3 : 120;
      const count = Math.max(0, Math.min(50, total - offset));
      const items = Array.from({ length: count }, (_, index) =>
        narrative(offset + index + 1)
      );
      return response({ success: true, data: items }, total);
    }
    if (url.includes("/api/admin/export")) {
      return response('"ID","Name"\r\n"1","Narrative 1"\r\n');
    }
    return response({ success: true, data: [] });
  }) as unknown as typeof fetch;
}

function renderNarratives() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NarrativesTab />
    </QueryClientProvider>
  );
}

const narrativeCalls = () => calls.filter((call) => call.url.includes("/api/admin/narratives"));

beforeEach(() => {
  calls = [];
  downloads = [];
  installFetch();

  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: jest.fn(() => "blob:mock"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: jest.fn(),
  });
  jest
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe("NarrativesTab — server-side pagination", () => {
  it("tải trang 2 bằng offset=50 và reset về trang 1 khi tìm kiếm", async () => {
    renderNarratives();

    expect(await screen.findByText("Trang 1 · 120 narratives")).toBeTruthy();
    expect(narrativeCalls()[0].url).toContain("limit=50");
    expect(narrativeCalls()[0].url).toContain("offset=0");

    fireEvent.click(screen.getByRole("button", { name: "Sau" }));

    expect(await screen.findByText("Trang 2 · 120 narratives")).toBeTruthy();
    expect(narrativeCalls().some((call) => call.url.includes("offset=50"))).toBe(true);

    fireEvent.change(screen.getByLabelText("Tìm kiếm narratives"), {
      target: { value: "Narrative 7" },
    });

    expect(await screen.findByText("Trang 1 · 3 narratives", undefined, { timeout: 3000 })).toBeTruthy();
    const last = narrativeCalls().at(-1)!;
    expect(last.url).toContain("offset=0");
    expect(last.url).toContain("q=Narrative");
  });
});

describe("NarrativesTab — Xuất CSV qua server", () => {
  it("gọi export với type=narratives và từ khoá hiện tại", async () => {
    renderNarratives();
    await screen.findByText("Trang 1 · 120 narratives");

    fireEvent.change(screen.getByLabelText("Tìm kiếm narratives"), {
      target: { value: "Narrative 7" },
    });
    await screen.findByText("Trang 1 · 3 narratives", undefined, { timeout: 3000 });

    fireEvent.click(screen.getByRole("button", { name: /Xuất CSV/ }));

    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.url.includes("/api/admin/export") &&
            call.url.includes("type=narratives") &&
            call.url.includes("q=Narrative")
        )
      ).toBe(true);
    });
    await waitFor(() => expect(downloads[0]).toMatch(/^narratives-\d{4}-\d{2}-\d{2}\.csv$/));
  });
});
