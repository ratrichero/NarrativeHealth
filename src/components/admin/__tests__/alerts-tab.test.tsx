/** @jest-environment jsdom */

/**
 * UI behaviour for the Alerts tab:
 *   - alert history pagination/search is server-side, and a new search resets
 *     the page back to offset 0 (regression: page 2 stayed active).
 *   - "Xuất CSV" downloads the server export with the current filters.
 *   - Preview runs evaluate with dryRun=1 and never refetches/writes history.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AlertsTab } from "../AlertsTab";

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

function historyItem(id: number, coinSymbol: string) {
  return {
    id,
    ruleId: 1,
    ruleName: "Rule A",
    triggerType: "health_below",
    triggeredAt: new Date(Date.UTC(2026, 11, 3, 10, 0, id % 60)).toISOString(),
    triggerDetail: { coinSymbol, value: 40, threshold: 50 },
    acknowledgedAt: null,
    acknowledgedBy: null,
    acknowledged: false,
  };
}

const rules = [
  {
    id: 1,
    name: "Rule A",
    scope: "global",
    triggerType: "health_below",
    triggerValue: 50,
    isActive: true,
  },
];

const evaluateResult = {
  rulesEvaluated: 1,
  coinsChecked: 1,
  alertsFired: 2,
  alertsDispatched: 0,
  errors: ["No health scores available to evaluate against."],
  outcomes: [],
  dryRun: true,
};

function installFetch() {
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.includes("/api/admin/alerts/rules")) {
      return response({ success: true, data: rules });
    }
    if (url.includes("/api/admin/alerts/history")) {
      const parsed = new URL(url, "http://localhost");
      const q = parsed.searchParams.get("q") ?? "";
      const offset = Number(parsed.searchParams.get("offset") ?? 0);
      const total = q ? 12 : 60;
      const count = Math.max(0, Math.min(50, total - offset));
      const items = Array.from({ length: count }, (_, index) =>
        historyItem(offset + index + 1, q ? "BTC" : "ETH")
      );
      return response({ success: true, data: items }, total);
    }
    if (url.includes("/api/admin/alerts/evaluate")) {
      return response({ success: true, data: evaluateResult });
    }
    if (url.includes("/api/admin/export")) {
      return response('"Time","Rule"\r\n"2026-12-03","Rule A"\r\n');
    }
    return response({ success: true, data: [] });
  }) as unknown as typeof fetch;
}

function renderAlerts() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AlertsTab />
    </QueryClientProvider>
  );
}

const historyCalls = () => calls.filter((call) => call.url.includes("/api/admin/alerts/history"));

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

describe("AlertsTab — history server-side pagination", () => {
  it("tải trang 2 bằng offset=50 và đưa về trang 1 khi đổi từ khoá", async () => {
    renderAlerts();

    expect(await screen.findByText("Trang 1 · 60 cảnh báo")).toBeTruthy();
    expect(historyCalls()[0].url).toContain("limit=50");
    expect(historyCalls()[0].url).toContain("offset=0");

    fireEvent.click(screen.getByRole("button", { name: "Sau" }));

    expect(await screen.findByText("Trang 2 · 60 cảnh báo")).toBeTruthy();
    expect(historyCalls().some((call) => call.url.includes("offset=50"))).toBe(true);

    fireEvent.change(screen.getByLabelText("Tìm kiếm alert rules và history"), {
      target: { value: "BTC" },
    });

    expect(await screen.findByText("Trang 1 · 12 cảnh báo", undefined, { timeout: 3000 })).toBeTruthy();

    const last = historyCalls().at(-1)!;
    expect(last.url).toContain("offset=0");
    expect(last.url).toContain("q=BTC");
  });
});

describe("AlertsTab — Xuất CSV qua server", () => {
  it("gọi /api/admin/export với bộ lọc hiện tại và tải file", async () => {
    renderAlerts();
    await screen.findByText("Trang 1 · 60 cảnh báo");

    fireEvent.change(screen.getByLabelText("Tìm kiếm alert rules và history"), {
      target: { value: "BTC" },
    });
    await screen.findByText("Trang 1 · 12 cảnh báo", undefined, { timeout: 3000 });

    fireEvent.click(screen.getByRole("button", { name: /Xuất CSV/ }));

    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.url.includes("/api/admin/export") &&
            call.url.includes("type=alerts") &&
            call.url.includes("q=BTC")
        )
      ).toBe(true);
    });
    await waitFor(() => expect(downloads[0]).toMatch(/^alerts-\d{4}-\d{2}-\d{2}\.csv$/));
  });
});

describe("AlertsTab — Preview dry-run", () => {
  it("chỉ gọi evaluate?dryRun=1, không refetch alert history", async () => {
    renderAlerts();
    await screen.findByText("Trang 1 · 60 cảnh báo");
    const historyBefore = historyCalls().length;

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    expect(await screen.findByText(/Preview \(chưa ghi\/gửi\)/)).toBeTruthy();
    const evaluateCalls = calls.filter((call) => call.url.includes("/api/admin/alerts/evaluate"));
    expect(evaluateCalls).toHaveLength(1);
    expect(evaluateCalls[0].url).toContain("dryRun=1");
    expect(evaluateCalls[0].init?.method).toBe("POST");
    expect(evaluateCalls.some((call) => !call.url.includes("dryRun=1"))).toBe(false);
    // Lỗi dữ liệu trống được hiển thị, không chỉ đếm số lỗi.
    expect(screen.getByText("No health scores available to evaluate against.")).toBeTruthy();

    // Dry-run không invalidate history → không có request history mới.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(historyCalls()).toHaveLength(historyBefore);
  });
});
