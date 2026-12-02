import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { NextRequest, NextResponse } from "next/server";

jest.mock("@/db", () => ({ db: { update: jest.fn(), insert: jest.fn() } }));
jest.mock("@/lib/auth/guard", () => ({
  authorizeCatalogWrite: jest.fn(),
  actorFromRequest: jest.fn(),
}));

import { db } from "@/db";
import { authorizeCatalogWrite, actorFromRequest } from "@/lib/auth/guard";
import { adminAuditLog } from "@/db/schema";
import { POST as narrativesPOST } from "../narratives/bulk-delete/route";
import { POST as coinsPOST } from "../coins/bulk-delete/route";
import { POST as eventsPOST } from "../events/bulk-delete/route";
import { POST as alertsPOST } from "../alerts/bulk-delete/route";

const dbm = db as unknown as { update: jest.Mock; insert: jest.Mock };

const guardMock = authorizeCatalogWrite as jest.MockedFunction<typeof authorizeCatalogWrite>;
const actorMock = actorFromRequest as jest.MockedFunction<typeof actorFromRequest>;

type RouteInfo = {
  name: string;
  post: (req: NextRequest) => Promise<Response>;
  entityType: string;
};

const ROUTES: RouteInfo[] = [
  { name: "narratives", post: narrativesPOST, entityType: "narrative" },
  { name: "coins", post: coinsPOST, entityType: "coin" },
  { name: "events", post: eventsPOST, entityType: "event" },
  { name: "alerts", post: alertsPOST, entityType: "alert_rule" },
];

const OVER_100_IDS = Array.from({ length: 101 }, (_, i) => i + 1);

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/x/bulk-delete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  guardMock.mockReset();
  guardMock.mockResolvedValue(null);
  actorMock.mockReset();
  actorMock.mockResolvedValue("ops@example.com");
  dbm.update.mockReset();
  dbm.insert.mockReset();
});

describe.each(ROUTES)("$name bulk-delete", (route) => {
  it("rejects empty ids with 400 and no DB writes", async () => {
    const res = await route.post(makeRequest({ ids: [] }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(dbm.update).not.toHaveBeenCalled();
    expect(dbm.insert).not.toHaveBeenCalled();
  });

  it("rejects over 100 ids with 400 and no DB writes", async () => {
    const res = await route.post(makeRequest({ ids: OVER_100_IDS }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(dbm.update).not.toHaveBeenCalled();
    expect(dbm.insert).not.toHaveBeenCalled();
  });

  it("returns 401 for unauthenticated requests and does not touch DB", async () => {
    guardMock.mockResolvedValueOnce(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
    const res = await route.post(makeRequest({ ids: [1, 2] }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { success: boolean };
    expect(body.success).toBe(false);
    expect(dbm.update).not.toHaveBeenCalled();
    expect(dbm.insert).not.toHaveBeenCalled();
  });

  it("soft-deletes ids and writes an audit log entry", async () => {
    const returningMock = jest.fn(async () => [{ id: 1 }, { id: 2 }]);
    const whereMock = jest.fn(() => ({ returning: returningMock }));
    const setMock = jest.fn((_value: unknown) => ({ where: whereMock }));
    dbm.update.mockReturnValue({ set: setMock });
    const valuesMock = jest.fn(async (_value: unknown) => undefined);
    dbm.insert.mockReturnValue({ values: valuesMock });

    const res = await route.post(makeRequest({ ids: [1, 2, 3] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { processed: number; succeeded: number; failed: number; errors: { id: number; message: string }[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.processed).toBe(3);
    expect(body.data.succeeded).toBe(2);
    expect(body.data.failed).toBe(1);
    expect(body.data.errors).toEqual([{ id: 3, message: "not found" }]);

    // soft-delete flag is applied
    expect(setMock).toHaveBeenCalledWith(expect.objectContaining({ isActive: false }));

    // audit log write must happen
    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "bulk_soft_delete",
        entityType: route.entityType,
        // actor phải lấy từ session, không phải hằng số "admin"
        actor: "ops@example.com",
        detail: expect.objectContaining({ succeeded: 2, failed: 1 }),
      })
    );
  });
});