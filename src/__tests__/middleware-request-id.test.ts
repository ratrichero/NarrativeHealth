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
import { logEvent } from "@/lib/obs/event-log";
import { middleware } from "@/middleware";

const verifyMock = verifySession as jest.MockedFunction<typeof verifySession>;
const logMock = logEvent as jest.MockedFunction<typeof logEvent>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fetchMock = jest.fn(async () => new Response("{}", { status: 200 }));

beforeEach(() => {
  verifyMock.mockReset();
  verifyMock.mockResolvedValue({ sub: "admin", username: "ops" } as never);
  logMock.mockReset();
  fetchMock.mockClear();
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
