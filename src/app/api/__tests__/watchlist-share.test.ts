import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/auth/admin-guard", () => ({
  isAdminRequest: jest.fn(),
  unauthorizedResponse: jest.fn(() => new Response(JSON.stringify({ success: false, error: "Unauthorized" }), { status: 401 })),
}));
jest.mock("@/lib/watchlist/share", () => ({
  createWatchlistShare: jest.fn(),
  revokeWatchlistShare: jest.fn(),
}));
jest.mock("@/lib/events/product-events", () => ({
  recordProductEvent: jest.fn(),
}));

import { isAdminRequest } from "@/lib/auth/admin-guard";
import { createWatchlistShare, revokeWatchlistShare } from "@/lib/watchlist/share";
import { POST } from "@/app/api/watchlist/share/route";
import { DELETE } from "@/app/api/watchlist/share/[id]/route";

const mockedIsAdmin = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;
const mockedCreate = createWatchlistShare as jest.MockedFunction<typeof createWatchlistShare>;
const mockedRevoke = revokeWatchlistShare as jest.MockedFunction<typeof revokeWatchlistShare>;

beforeEach(() => {
  mockedIsAdmin.mockReset();
  mockedCreate.mockReset();
  mockedRevoke.mockReset();
});

describe("POST /api/watchlist/share", () => {
  it("creates a share link for an admin", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    mockedCreate.mockResolvedValueOnce({
      id: 7,
      token: "token-123",
      expiresAt: "2026-12-08T00:00:00.000Z",
    });
    const response = await POST();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      success: true,
      data: {
        id: 7,
        url: "/watchlist/share/token-123",
        expiresAt: "2026-12-08T00:00:00.000Z",
      },
    });
  });

  it("rejects non-admins", async () => {
    mockedIsAdmin.mockResolvedValueOnce(false);
    const response = await POST();
    expect(response.status).toBe(401);
  });

  it("returns 500 when creation throws", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    mockedCreate.mockRejectedValueOnce(new Error("db down"));
    const response = await POST();
    expect(response.status).toBe(500);
  });
});

describe("DELETE /api/watchlist/share/[id]", () => {
  it("revokes an existing link", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    mockedRevoke.mockResolvedValueOnce(true);
    const response = await DELETE(new Request("http://localhost"), {
      params: Promise.resolve({ id: "3" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(mockedRevoke).toHaveBeenCalledWith(3);
  });

  it("returns 404 when nothing was revoked", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    mockedRevoke.mockResolvedValueOnce(false);
    const response = await DELETE(new Request("http://localhost"), {
      params: Promise.resolve({ id: "99" }),
    });
    expect(response.status).toBe(404);
  });

  it("rejects invalid ids", async () => {
    mockedIsAdmin.mockResolvedValueOnce(true);
    const response = await DELETE(new Request("http://localhost"), {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(response.status).toBe(400);
  });

  it("rejects non-admins", async () => {
    mockedIsAdmin.mockResolvedValueOnce(false);
    const response = await DELETE(new Request("http://localhost"), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(response.status).toBe(401);
  });
});
