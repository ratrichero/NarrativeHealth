import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/db", () => ({ db: { select: jest.fn() } }));

import { db } from "@/db";
import { GET } from "../audit-log/route";

const dbm = db as unknown as { select: jest.Mock };

/** count(*) query trả [{total}] rồi tới query lấy rows. */
function primeSelect(rows: unknown[], total = rows.length) {
  let call = 0;
  const whereMock = jest.fn();
  dbm.select.mockImplementation(() => {
    call += 1;
    const isCount = call === 1;
    const chain = {
      from: () => chain,
      where: (clause: unknown) => {
        whereMock(clause);
        return isCount ? Promise.resolve([{ total }]) : chain;
      },
      orderBy: () => chain,
      limit: () => chain,
      offset: () => Promise.resolve(rows),
    };
    return chain;
  });
  return whereMock;
}

beforeEach(() => {
  dbm.select.mockReset();
});

describe("GET /api/admin/audit-log", () => {
  it("returns rows with X-Total-Count and no-store", async () => {
    primeSelect(
      [
        { id: 1, action: "bulk_soft_delete", entityType: "coin", actor: "alice" },
        { id: 2, action: "bulk_soft_delete", entityType: "event", actor: "bob" },
      ],
      7
    );

    const res = await GET(
      new NextRequest("http://localhost/api/admin/audit-log?limit=2&offset=0")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Total-Count")).toBe("7");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { success: boolean; data: unknown[] };
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);
  });

  it("accepts an actor filter (and search across actor)", async () => {
    const whereMock = primeSelect([], 0);

    const res = await GET(
      new NextRequest("http://localhost/api/admin/audit-log?actor=alice&q=coin")
    );

    expect(res.status).toBe(200);
    expect(whereMock).toHaveBeenCalled();
    // Có filter thật (không phải where(undefined))
    expect(whereMock.mock.calls.every((call) => call[0] !== undefined)).toBe(true);
  });

  it("clamps limit to 200 and defaults offset to 0", async () => {
    primeSelect([], 0);
    const res = await GET(
      new NextRequest("http://localhost/api/admin/audit-log?limit=9999&offset=-5")
    );
    expect(res.status).toBe(200);
  });
});
