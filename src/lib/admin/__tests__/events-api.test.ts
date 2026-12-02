import { describe, expect, it, jest, beforeEach, afterEach } from "@jest/globals";
import { fetchEvents } from "../events-api";

const originalFetch = global.fetch;

function mockFetch(headers: Record<string, string>, body: unknown) {
  const response = {
    ok: true,
    json: async () => body,
    headers: { get: (name: string) => headers[name] ?? null },
  };
  const fn = jest.fn(async () => response as unknown as Response);
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

beforeEach(() => {
  global.fetch = originalFetch;
  // fetchEvents dựng URL từ window.location.origin (môi trường browser thật).
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: "http://localhost:3000" },
  };
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe("fetchEvents", () => {
  it("sends risk/type/status/search to the API so filtering is server-side", async () => {
    const fn = mockFetch({ "X-Total-Count": "42" }, { success: true, data: [{ id: 1 }] });

    const result = await fetchEvents({
      status: "active",
      riskLevel: "CRITICAL",
      eventType: "TOKEN_UNLOCK",
      q: "unlock",
      limit: 50,
      offset: 100,
    });

    const url = new URL(String((fn.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/api/events");
    expect(url.searchParams.get("riskLevel")).toBe("CRITICAL");
    expect(url.searchParams.get("eventType")).toBe("TOKEN_UNLOCK");
    expect(url.searchParams.get("status")).toBe("active");
    expect(url.searchParams.get("q")).toBe("unlock");
    expect(url.searchParams.get("offset")).toBe("100");
    expect(result.total).toBe(42);
    expect(result.items).toEqual([{ id: 1 }]);
  });

  it('omits "all" filters instead of sending them', async () => {
    const fn = mockFetch({}, { success: true, data: [] });

    await fetchEvents({ riskLevel: "all", eventType: "all", status: "all" });

    const url = new URL(String((fn.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.has("riskLevel")).toBe(false);
    expect(url.searchParams.has("eventType")).toBe(false);
  });

  it("throws the API error message", async () => {
    mockFetch({}, { success: false, error: "Failed to fetch events" });
    await expect(fetchEvents()).rejects.toThrow("Failed to fetch events");
  });
});
