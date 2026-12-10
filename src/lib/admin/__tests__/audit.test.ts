import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/db", () => ({ db: { insert: jest.fn() } }));
jest.mock("@/lib/auth/guard", () => ({ actorFromRequest: jest.fn() }));
jest.mock("@/lib/obs/event-log", () => ({ logEvent: jest.fn() }));

import { db } from "@/db";
import { actorFromRequest } from "@/lib/auth/guard";
import { logEvent } from "@/lib/obs/event-log";
import { adminAuditLog } from "@/db/schema";
import { recordAdminAudit } from "../audit";

const dbm = db as unknown as { insert: jest.Mock };
const actorMock = actorFromRequest as jest.MockedFunction<typeof actorFromRequest>;
const logMock = logEvent as jest.MockedFunction<typeof logEvent>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let valuesMock: jest.Mock;

function request(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/coins/7", {
    method: "DELETE",
    headers,
  });
}

function auditValues(): Record<string, unknown> {
  return valuesMock.mock.calls[0][0] as Record<string, unknown>;
}

beforeEach(() => {
  valuesMock = jest.fn(async () => undefined);
  dbm.insert.mockReset();
  dbm.insert.mockReturnValue({ values: valuesMock });
  actorMock.mockReset();
  actorMock.mockResolvedValue("ops@example.com");
  logMock.mockReset();
});

describe("recordAdminAudit", () => {
  it("writes the incoming x-request-id into the audit row and the structured log", async () => {
    await recordAdminAudit(request({ "x-request-id": "req-flow-42" }), {
      action: "soft_delete",
      entityType: "coin",
      entityId: 7,
      detail: { symbol: "BTC" },
    });

    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    expect(auditValues()).toEqual({
      action: "soft_delete",
      entityType: "coin",
      entityId: 7,
      actor: "ops@example.com",
      requestId: "req-flow-42",
      detail: { symbol: "BTC" },
    });
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.audit",
      expect.objectContaining({
        requestId: "req-flow-42",
        action: "soft_delete",
        entityType: "coin",
        entityId: 7,
        actor: "ops@example.com",
        method: "DELETE",
        path: "/api/coins/7",
      })
    );
  });

  it("generates one id and uses it for both the row and the log", async () => {
    await recordAdminAudit(request(), {
      action: "restore",
      entityType: "narrative",
      entityId: 1,
    });

    const requestId = auditValues().requestId;
    expect(String(requestId)).toMatch(UUID_RE);
    expect(Number(auditValues().entityId)).toBe(1);
    expect(auditValues().detail).toBeNull();
    expect(logMock).toHaveBeenCalledWith(
      "info",
      "admin.audit",
      expect.objectContaining({ requestId })
    );
  });

  it("prefers an explicit actor and keeps unknown fields out of the row", async () => {
    await recordAdminAudit(request({ "x-request-id": "req-actor" }), {
      action: "bulk_soft_delete",
      entityType: "coin",
      actor: "cli",
      detail: { ids: [1, 2] },
    });

    expect(actorMock).not.toHaveBeenCalled();
    expect(auditValues()).toEqual({
      action: "bulk_soft_delete",
      entityType: "coin",
      entityId: null,
      actor: "cli",
      requestId: "req-actor",
      detail: { ids: [1, 2] },
    });
  });
});
