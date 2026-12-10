/**
 * GET /api/admin/export — mỗi `type` trả đúng bộ cột CSV của nó, giữ bộ lọc mà
 * dashboard đang dùng, và từ chối type lạ bằng 400 thay vì xuất dữ liệu sai.
 */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

jest.mock("@/db", () => ({ db: { select: jest.fn() } }));

import { db } from "@/db";
import {
  adminAuditLog,
  alertHistory,
  coins,
  eventRisks,
  narratives,
} from "@/db/schema";
import { GET } from "../route";

const dbm = db as unknown as { select: jest.Mock };

type Row = Record<string, unknown>;

let rowsByTable: Map<unknown, Row[]>;
let builders: Array<{ table?: unknown; whereArg?: unknown; limitArg?: unknown }>;

/** Builder giả lập chuỗi select().from().where().orderBy().limit(). */
function makeChain() {
  const calls: { table?: unknown; whereArg?: unknown; limitArg?: unknown } = {};
  builders.push(calls);
  const chain: Record<string, unknown> = {};
  chain.from = jest.fn((table: unknown) => {
    calls.table = table;
    return chain;
  });
  chain.innerJoin = jest.fn(() => chain);
  chain.where = jest.fn((arg: unknown) => {
    calls.whereArg = arg;
    return chain;
  });
  chain.orderBy = jest.fn(() => chain);
  chain.limit = jest.fn(async (n: number) => {
    calls.limitArg = n;
    return rowsByTable.get(calls.table) ?? [];
  });
  return chain;
}

function request(query: string) {
  return new NextRequest(`http://localhost/api/admin/export${query}`);
}

function lines(csv: string): string[] {
  return csv.replace(/^\uFEFF/, "").trimEnd().split("\r\n");
}

beforeEach(() => {
  rowsByTable = new Map();
  builders = [];
  dbm.select.mockReset();
  dbm.select.mockImplementation(() => makeChain());
});

describe("GET /api/admin/export — CSV theo type", () => {
  it("trả audit log với cột Time, Actor, Action, Request ID", async () => {
    rowsByTable.set(adminAuditLog, [
      {
        createdAt: "2026-12-10 08:00:00",
        actor: "ops@example.com",
        action: "soft_delete",
        requestId: "req-1",
        entityType: "coin",
        entityId: 7,
        detail: { symbol: "BTC" },
      },
    ]);

    const res = await GET(request("?type=audit"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"$/
    );
    expect(res.headers.get("cache-control")).toBe("no-store");

    const [header, first] = lines(await res.text());
    expect(header).toBe('"Time","Actor","Action","Request ID","Entity type","Entity ID","Detail"');
    expect(first).toContain('"soft_delete"');
    expect(first).toContain('"req-1"');
    // detail là object → JSON, không phải [object Object]
    expect(first).toContain('""symbol"":""BTC""');
  });

  it("trả events với đúng bộ cột và giá trị", async () => {
    rowsByTable.set(eventRisks, [
      {
        id: 3,
        title: "ETF approval",
        eventType: "regulation",
        eventDate: "2026-12-01",
        riskLevel: "high",
        riskScore: 80,
        coinId: 1,
        expiresAt: "2026-12-31",
        isActive: true,
      },
    ]);

    const res = await GET(request("?type=events&status=active"));

    const [header, first] = lines(await res.text());
    expect(res.status).toBe(200);
    expect(header).toBe(
      '"ID","Title","Event type","Event date","Risk level","Risk score","Coin ID","Expires at","Active"'
    );
    expect(first).toContain('"ETF approval"');
    expect(first).toContain('"true"');
    expect(builders[0].limitArg).toBe(10_000);
  });

  it("trả narratives và coins với cột riêng của từng loại", async () => {
    rowsByTable.set(narratives, [{ id: 1, name: "AI", description: "AI coins", isActive: true }]);
    rowsByTable.set(coins, [
      {
        id: 1,
        symbol: "BTC",
        name: "Bitcoin",
        binanceSpotSymbol: "BTCUSDT",
        binanceFuturesSymbol: null,
        coingeckoId: "bitcoin",
        isActive: true,
      },
    ]);

    const nar = lines(await (await GET(request("?type=narratives"))).text());
    const coin = lines(await (await GET(request("?type=coins"))).text());

    expect(nar[0]).toBe('"ID","Name","Description","Active"');
    expect(nar[1]).toContain('"AI"');
    expect(coin[0]).toBe('"ID","Symbol","Name","Binance spot","Binance futures","CoinGecko","Active"');
    expect(coin[1]).toContain('"BTC"');
    // null → ô rỗng, không phải chữ "null"
    expect(coin[1]).not.toContain('"null"');
  });

  it("trả alert history với cột Time, Rule, Trigger", async () => {
    rowsByTable.set(alertHistory, [
      {
        triggeredAt: "2026-12-10 09:00:00",
        ruleName: "Price spike",
        triggerType: "price",
        acknowledgedAt: null,
        acknowledgedBy: "ops@example.com",
        triggerDetail: { pct: 12 },
      },
    ]);

    const res = await GET(request("?type=alerts"));
    const [header, first] = lines(await res.text());

    expect(res.status).toBe(200);
    expect(header).toBe('"Time","Rule","Trigger","Acknowledged by","Detail"');
    expect(first).toContain('"Price spike"');
    expect(builders[0].table).toBe(alertHistory);
  });
});

describe("GET /api/admin/export — bộ lọc", () => {
  it("đẩy q, entityType, action, actor vào where của query audit", async () => {
    rowsByTable.set(adminAuditLog, []);
    const res = await GET(
      request("?type=audit&q=BTC&entityType=coin&action=soft_delete&actor=ops")
    );

    expect(res.status).toBe(200);
    expect(builders).toHaveLength(1);
    expect(builders[0].whereArg).toBeDefined();
  });

  it("chỉ thêm điều kiện khi thật sự có filter", async () => {
    rowsByTable.set(eventRisks, []);
    await GET(request("?type=events"));
    expect(builders[0].whereArg).toBeDefined(); // mặc định status=active

    builders = [];
    rowsByTable.set(coins, []);
    await GET(request("?type=coins"));
    expect(builders[0].whereArg).toBeUndefined(); // coins không có filter → không where

    builders = [];
    rowsByTable.set(narratives, []);
    await GET(request("?type=narratives&q="));
    expect(builders[0].whereArg).toBeUndefined(); // q rỗng → bỏ qua
  });

  it("lọc theo cột của đúng bảng cho từng type", async () => {
    await GET(request("?type=coins&q=btc"));
    expect(builders[0].table).toBe(coins);

    builders = [];
    await GET(request("?type=narratives&q=ai"));
    expect(builders[0].table).toBe(narratives);

    builders = [];
    await GET(request("?type=audit&q=req-1"));
    expect(builders[0].table).toBe(adminAuditLog);
  });
});

describe("GET /api/admin/export — type không hợp lệ", () => {
  it.each([
    ["không có type", ""],
    ["type lạ", "?type=users"],
    ["type khác hoa thường", "?type=AUDIT"],
  ])("trả 400 khi %s", async (_label, query) => {
    const res = await GET(request(query));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: "Unknown export type.",
    });
    expect(dbm.select).not.toHaveBeenCalled();
  });
});
