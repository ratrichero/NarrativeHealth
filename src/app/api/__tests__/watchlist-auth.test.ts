import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

// WATCHLIST-PRIVATE: 4 handler phải fail-closed khi không có admin session và
// không chạm DB; khi có admin session, GET phải trả 200 (guard không được luôn
// trả false).

const mockSelect = jest.fn();

jest.mock("@/db", () => {
  const schema = jest.requireActual("@/db/schema") as object;
  return {
    db: {
      select: (...args: unknown[]) => mockSelect(...args),
      insert: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    pool: {},
    ...schema,
  };
});

jest.mock("@/lib/auth/admin-guard", () => ({
  isAdminRequest: jest.fn(async () => false),
  unauthorizedResponse: () =>
    Response.json(
      { success: false, error: "Unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } }
    ),
}));

import { isAdminRequest } from "@/lib/auth/admin-guard";
import { GET, POST } from "@/app/api/watchlist/route";
import { DELETE, PUT } from "@/app/api/watchlist/[id]/route";

const mockedIsAdmin = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;

/** Chain tối thiểu cho `select().from().innerJoin().orderBy()`. */
function emptyQuery() {
  const builder = {
    from: () => builder,
    innerJoin: () => builder,
    where: () => builder,
    orderBy: async () => [],
  };
  return builder;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  mockSelect.mockReset();
  mockSelect.mockReturnValue(emptyQuery() as never);
  mockedIsAdmin.mockResolvedValue(false);
});

describe("watchlist API requires an admin session", () => {
  it("GET is 401 and no-store without touching DB", async () => {
    const response = await GET();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).error).toBe("Unauthorized");
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("POST is 401 without touching DB", async () => {
    const request = new NextRequest("http://localhost/api/watchlist", {
      method: "POST",
      body: JSON.stringify({ coinId: 1 }),
      headers: { "content-type": "application/json" },
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("DELETE is 401 without touching DB", async () => {
    const request = new NextRequest("http://localhost/api/watchlist/1", {
      method: "DELETE",
    });
    const response = await DELETE(request, params("1"));
    expect(response.status).toBe(401);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("PUT is 401 without touching DB", async () => {
    const request = new NextRequest("http://localhost/api/watchlist/1", {
      method: "PUT",
      body: JSON.stringify({ note: "x" }),
      headers: { "content-type": "application/json" },
    });
    const response = await PUT(request, params("1"));
    expect(response.status).toBe(401);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("GET returns 200 for an admin session", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: [] });
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });
});
