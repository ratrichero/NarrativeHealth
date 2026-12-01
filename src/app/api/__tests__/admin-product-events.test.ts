import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/auth/admin-guard", () => ({
  isAdminRequest: jest.fn(),
  unauthorizedResponse: jest.fn(
    () => new Response(JSON.stringify({ success: false, error: "Unauthorized" }), { status: 401 })
  ),
}));
jest.mock("@/lib/events/product-events", () => ({
  summarizeProductEvents: jest.fn(),
}));

import { isAdminRequest } from "@/lib/auth/admin-guard";
import { summarizeProductEvents } from "@/lib/events/product-events";
import { GET } from "@/app/api/admin/product-events/route";

const mockedIsAdmin = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;
const mockedSummarize = summarizeProductEvents as jest.MockedFunction<typeof summarizeProductEvents>;

beforeEach(() => {
  mockedIsAdmin.mockReset();
  mockedSummarize.mockReset();
  mockedIsAdmin.mockResolvedValue(true);
});

describe("GET /api/admin/product-events", () => {
  it("rejects non-admins", async () => {
    mockedIsAdmin.mockResolvedValueOnce(false);
    const response = await GET();
    expect(response.status).toBe(401);
  });

  it("returns the 30-day summary", async () => {
    mockedSummarize.mockResolvedValueOnce({
      since: "2026-12-01T00:00:00.000Z",
      counts: { user_login: 2 },
      realUserLogins: 1,
      testUserLogins: 1,
    });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      success: true,
      data: {
        since: "2026-12-01T00:00:00.000Z",
        counts: { user_login: 2 },
        realUserLogins: 1,
        testUserLogins: 1,
      },
    });
    expect(mockedSummarize).toHaveBeenCalledWith(30);
  });

  it("returns 500 when the summary fails", async () => {
    mockedSummarize.mockRejectedValueOnce(new Error("db down"));
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      error: "Failed to summarize product events",
    });
  });
});
