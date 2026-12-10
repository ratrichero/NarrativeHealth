/**
 * REQUEST-ID end-to-end ở tầng route: id do client/proxy gửi phải xuất hiện ở
 * cả `admin_audit_log.request_id` và dòng structured log của cùng mutation.
 */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/db", () => ({ db: { update: jest.fn(), insert: jest.fn() } }));
jest.mock("@/lib/auth/guard", () => ({
  authorizeCatalogWrite: jest.fn(),
  actorFromRequest: jest.fn(),
}));
jest.mock("@/lib/obs/event-log", () => ({ logEvent: jest.fn() }));
jest.mock("@/lib/services/alert.service", () => ({
  alertService: {
    acknowledgeAlert: jest.fn(async () => undefined),
    acknowledgeAlerts: jest.fn(async () => 2),
    acknowledgeAllUnacknowledged: jest.fn(async () => 3),
  },
}));

import { db } from "@/db";
import { authorizeCatalogWrite, actorFromRequest } from "@/lib/auth/guard";
import { logEvent } from "@/lib/obs/event-log";
import { adminAuditLog } from "@/db/schema";
import { POST as bulkDeleteCoins } from "../coins/bulk-delete/route";
import { POST as acknowledgeAlert } from "../alerts/[id]/acknowledge/route";
import { POST as bulkResetAlerts } from "../alerts/bulk-reset/route";

const dbm = db as unknown as { update: jest.Mock; insert: jest.Mock };
const guardMock = authorizeCatalogWrite as jest.MockedFunction<typeof authorizeCatalogWrite>;
const actorMock = actorFromRequest as jest.MockedFunction<typeof actorFromRequest>;
const logMock = logEvent as jest.MockedFunction<typeof logEvent>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let valuesMock: jest.Mock;

function makeRequest(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/admin/coins/bulk-delete", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ ids: [1, 2] }),
  });
}

beforeEach(() => {
  guardMock.mockReset();
  guardMock.mockResolvedValue(null);
  actorMock.mockReset();
  actorMock.mockResolvedValue("ops@example.com");
  logMock.mockReset();
  valuesMock = jest.fn(async () => undefined);
  dbm.insert.mockReset();
  dbm.insert.mockReturnValue({ values: valuesMock });
  dbm.update.mockReset();
  dbm.update.mockReturnValue({
    set: () => ({ where: () => ({ returning: async () => [{ id: 1 }, { id: 2 }] }) }),
  });
});

describe("admin mutation request id", () => {
  it("carries the incoming x-request-id through to the audit row and the log", async () => {
    const res = await bulkDeleteCoins(
      makeRequest({ "x-request-id": "req-e2e-777" })
    );
    expect(res.status).toBe(200);

    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "req-e2e-777", actor: "ops@example.com" })
    );
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.audit",
      expect.objectContaining({
        requestId: "req-e2e-777",
        action: "bulk_soft_delete",
        entityType: "coin",
        actor: "ops@example.com",
        path: "/api/admin/coins/bulk-delete",
      })
    );
  });

  it("uses one generated id for both the row and the log when the header is absent", async () => {
    await bulkDeleteCoins(makeRequest());

    const row = valuesMock.mock.calls[0][0] as Record<string, unknown>;
    expect(String(row.requestId)).toMatch(UUID_RE);
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.audit",
      expect.objectContaining({ requestId: row.requestId })
    );
  });

  it("ignores an unsafe id instead of writing it to the audit row", async () => {
    // Header có space vẫn hợp lệ với HTTP nhưng không lọt vào log một dòng.
    await bulkDeleteCoins(makeRequest({ "x-request-id": "req-1 level=error" }));

    const row = valuesMock.mock.calls[0][0] as Record<string, unknown>;
    expect(String(row.requestId)).toMatch(UUID_RE);
  });

  it("carries the request id into the audit row for alerts bulk acknowledge", async () => {
    const req = new NextRequest("http://localhost/api/admin/alerts/bulk-reset", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-ack-42" },
      body: JSON.stringify({ ids: [7, 8] }),
    });
    const res = await bulkResetAlerts(req);
    expect(res.status).toBe(200);

    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "req-ack-42",
        action: "bulk_acknowledge",
        entityType: "alert_history",
        actor: "ops@example.com",
        detail: expect.objectContaining({ ids: [7, 8], processed: 2 }),
      })
    );
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.audit",
      expect.objectContaining({
        requestId: "req-ack-42",
        action: "bulk_acknowledge",
        entityType: "alert_history",
        path: "/api/admin/alerts/bulk-reset",
      })
    );
  });

  it("carries the request id into the audit row for a single alert acknowledge", async () => {
    const req = new NextRequest("http://localhost/api/admin/alerts/5/acknowledge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-ack-55" },
      body: JSON.stringify({}),
    });
    const res = await acknowledgeAlert(req, { params: Promise.resolve({ id: "5" }) });
    expect(res.status).toBe(200);

    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "req-ack-55",
        action: "acknowledge",
        entityType: "alert_history",
        entityId: 5,
      })
    );
  });

  it("does not log or audit a mutation that was rejected by the guard", async () => {
    const { NextResponse } = await import("next/server");
    guardMock.mockResolvedValueOnce(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
    const res = await bulkDeleteCoins(makeRequest({ "x-request-id": "req-denied" }));

    expect(res.status).toBe(401);
    expect(dbm.insert).not.toHaveBeenCalled();
    expect(logMock).not.toHaveBeenCalled();
  });
});
