import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { NextRequest, NextResponse } from "next/server";

jest.mock("@/db", () => ({ db: { select: jest.fn(), update: jest.fn(), insert: jest.fn() } }));
jest.mock("@/lib/auth/guard", () => ({
  authorizeCatalogWrite: jest.fn(),
  actorFromRequest: jest.fn(),
}));

import { db } from "@/db";
import { authorizeCatalogWrite, actorFromRequest } from "@/lib/auth/guard";
import { adminAuditLog, coins } from "@/db/schema";

const dbm = db as any;
const guardMock = authorizeCatalogWrite as jest.MockedFunction<typeof authorizeCatalogWrite>;
const actorMock = actorFromRequest as jest.MockedFunction<typeof actorFromRequest>;

function primeDb() {
  dbm.select.mockReturnValue({
    from: () => ({ where: () => ({ limit: () => Promise.resolve([{ id: 1, symbol: "BTC", name: "Bitcoin" }]) }) }),
  });
  dbm.update.mockReturnValue({
    set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 1, symbol: "BTC", name: "Bitcoin" }]) }) }),
  });
  const valuesMock = jest.fn();
  valuesMock.mockImplementation(() => Promise.resolve());
  dbm.insert.mockReturnValue({ values: valuesMock });
}

beforeEach(() => {
  guardMock.mockReset();
  guardMock.mockResolvedValue(null);
  actorMock.mockReset();
  actorMock.mockResolvedValue("ops@example.com");
  dbm.select.mockReset();
  dbm.update.mockReset();
  dbm.insert.mockReset();
  primeDb();
});

describe("coin delete audit actor", () => {
  it("writes admin_audit_log with actor from session", async () => {
    // import DELETE lazily to avoid route module graph issues
    const { DELETE } = await import("../route");
    const req = new NextRequest("http://localhost/api/coins/1", { method: "DELETE" });
    const res = await DELETE(req, { params: Promise.resolve({ id: "1" }) });
    expect(res.status).toBe(200);
    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    const valuesCall = dbm.insert.mock.results[0].value.values.mock.calls[0][0];
    expect(valuesCall).toEqual(expect.objectContaining({ actor: "ops@example.com", action: "soft_delete", entityType: "coin" }));
  });
});

describe("coin restore audit actor", () => {
  it("writes admin_audit_log with actor from session", async () => {
    const { POST } = await import("../restore/route");
    const req = new NextRequest("http://localhost/api/coins/1/restore", { method: "POST" });
    const res = await POST(req, { params: Promise.resolve({ id: "1" }) });
    expect(res.status).toBe(200);
    expect(dbm.insert).toHaveBeenCalledWith(adminAuditLog);
    const valuesCall = dbm.insert.mock.results[0].value.values.mock.calls[0][0];
    expect(valuesCall).toEqual(expect.objectContaining({ actor: "ops@example.com", action: "restore", entityType: "coin" }));
  });
});
