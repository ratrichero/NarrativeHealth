/**
 * REQUEST-ID ở middleware: id đến từ proxy/client được giữ nguyên trong
 * response header và trong structured log của admin mutation; id lạ bị thay
 * bằng UUID mới thay vì chép nguyên vào log.
 */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "nh_session",
  verifySession: jest.fn(),
}));
jest.mock("@/lib/http/same-origin", () => ({
  isCrossSiteMutation: jest.fn(() => false),
  parseTrustedOrigins: jest.fn(() => []),
}));
jest.mock("@/lib/obs/event-log", () => ({ logEvent: jest.fn() }));

import { verifySession } from "@/lib/auth/session";
import { isCrossSiteMutation } from "@/lib/http/same-origin";
import { logEvent } from "@/lib/obs/event-log";
import { middleware } from "@/middleware";

const verifyMock = verifySession as jest.MockedFunction<typeof verifySession>;
const crossSiteMock = isCrossSiteMutation as jest.MockedFunction<typeof isCrossSiteMutation>;
const logMock = logEvent as jest.MockedFunction<typeof logEvent>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fetchMock = jest.fn<(...args: unknown[]) => Promise<Response>>(
  async () => new Response("{}", { status: 200 })
);

beforeEach(() => {
  verifyMock.mockReset();
  verifyMock.mockResolvedValue({ sub: "admin", username: "ops" } as never);
  logMock.mockReset();
  fetchMock.mockClear();
  fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
  (globalThis as { fetch: unknown }).fetch = fetchMock;
});

function adminMutation(headers: Record<string, string>) {
  return new NextRequest("http://localhost/api/admin/coins/bulk-delete", {
    method: "POST",
    headers: { cookie: "nh_session=token", ...headers },
  });
}

function catalogMutation(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/coins", {
    method: "POST",
    headers,
  });
}

describe("middleware request id", () => {
  it("keeps the incoming id on the response and in the admin mutation log", async () => {
    const res = await middleware(adminMutation({ "x-request-id": "req-mw-1" }));

    expect(res.headers.get("x-request-id")).toBe("req-mw-1");
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.mutation.received",
      expect.objectContaining({
        requestId: "req-mw-1",
        method: "POST",
        path: "/api/admin/coins/bulk-delete",
        scope: "admin",
      })
    );
  });

  it("generates one id when the header is missing and uses it everywhere", async () => {
    const res = await middleware(adminMutation({}));

    const id = res.headers.get("x-request-id");
    expect(id).toMatch(UUID_RE);
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.mutation.received",
      expect.objectContaining({ requestId: id })
    );
  });

  it("replaces an unsafe id instead of copying it into the log", async () => {
    // Header có space vẫn hợp lệ với HTTP nhưng không lọt vào log một dòng.
    const res = await middleware(adminMutation({ "x-request-id": "x level=error" }));

    const id = res.headers.get("x-request-id");
    expect(id).toMatch(UUID_RE);
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.mutation.received",
      expect.objectContaining({ requestId: id })
    );
  });

  it("logs catalog mutations that middleware does not authenticate itself", async () => {
    await middleware(catalogMutation({ "x-request-id": "req-catalog-9" }));

    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.mutation.received",
      expect.objectContaining({
        requestId: "req-catalog-9",
        path: "/api/coins",
        scope: "catalog",
      })
    );
  });

  it("returns the id on a rejected admin request too", async () => {
    verifyMock.mockResolvedValue(null as never);
    const res = await middleware(adminMutation({ "x-request-id": "req-denied-1" }));

    expect(res.status).toBe(401);
    expect(res.headers.get("x-request-id")).toBe("req-denied-1");
    expect(logMock).not.toHaveBeenCalled();
  });
});

function pageRequest(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, { headers });
}

describe("middleware request id on pass-through responses", () => {
  it("keeps the incoming id on /api/health", async () => {
    const res = await middleware(
      pageRequest("/api/health", { "x-request-id": "req-health-1" })
    );

    expect(res.headers.get("x-request-id")).toBe("req-health-1");
  });

  it("generates one id on a normal page", async () => {
    const res = await middleware(pageRequest("/"));

    expect(res.headers.get("x-request-id")).toMatch(UUID_RE);
  });

  it("uses the same id in the pass-through header and the catalog log", async () => {
    const res = await middleware(catalogMutation({}));

    const id = res.headers.get("x-request-id");
    expect(id).toMatch(UUID_RE);
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.mutation.received",
      expect.objectContaining({ requestId: id })
    );
  });

  it("adds the id to the login redirect for a protected admin page", async () => {
    verifyMock.mockResolvedValue(null as never);
    const res = await middleware(
      pageRequest("/admin", { "x-request-id": "req-admin-redirect" })
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("x-request-id")).toBe("req-admin-redirect");
  });

  it("adds the id to a CSRF rejection", async () => {
    crossSiteMock.mockReturnValueOnce(true);
    const res = await middleware(
      pageRequest("/api/auth/login", { "x-request-id": "req-csrf-1" })
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("x-request-id")).toBe("req-csrf-1");
  });
});

describe("middleware user-auth layer and scheduler token routes", () => {
  function enableUserAuth() {
    verifyMock.mockResolvedValue(null as never);
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/api/auth/mode")) {
        return new Response(JSON.stringify({ success: true, data: { authEnabled: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });
  }

  const schedulerPaths = [
    "/api/refresh",
    "/api/refresh/cleanup",
    "/api/refresh/coin/30",
    "/api/refresh/narrative/7",
    "/api/catalyst/sync",
    "/api/track-record/snapshots",
    "/api/square/movers",
    "/api/market/radar/cohort",
    "/api/market/radar/bias-outcomes",
    "/api/market/radar/outbox",
    "/api/scheduler/p3/execute",
  ];

  it("blocks a normal API when global auth is on and there is no session", async () => {
    enableUserAuth();
    const res = await middleware(new NextRequest("http://localhost/api/coins", { method: "POST" }));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      success: false,
      error: "Unauthorized — login required.",
    });
  });

  it.each(schedulerPaths)("lets scheduler route %s reach the route auth instead of login wall", async (path) => {
    enableUserAuth();
    const res = await middleware(new NextRequest(`http://localhost${path}`, { method: "POST" }));

    expect(res.status).not.toBe(401);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    // Không gọi probe user-auth cho đường scheduler.
    const authModeCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/api/auth/mode")
    );
    expect(authModeCalls).toHaveLength(0);
  });

  it("does not open other /api/scheduler or /api/refresh paths", async () => {
    enableUserAuth();
    for (const path of ["/api/scheduler/other", "/api/refresh/other", "/api/refresh/coin/30/extra"]) {
      const res = await middleware(new NextRequest(`http://localhost${path}`, { method: "POST" }));
      expect(res.status).toBe(401);
    }
  });
});
