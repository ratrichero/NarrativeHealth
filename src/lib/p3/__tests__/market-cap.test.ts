// MARKET-CAP-02: chọn market cap mới nhất hợp lệ, không phụ thuộc source/thứ tự dòng.

import { describe, expect, it, jest } from "@jest/globals";

const executeMock = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({ rows: [] }));
jest.mock("@/db", () => ({ db: { execute: (...args: unknown[]) => executeMock(...args) } }));

import { loadLatestMarketCaps, summarizeLatestMarketCaps } from "../market-cap";

describe("summarizeLatestMarketCaps", () => {
  it("giữ giá trị dương lớn nhất theo ngày mới nhất, bỏ null/0/âm", () => {
    const map = summarizeLatestMarketCaps([
      { coin_id: 1, date: "2026-12-24", market_cap: 100 },
      { coin_id: 1, date: "2026-12-24", market_cap: 120 },
      { coin_id: 1, date: "2026-12-23", market_cap: 999 },
      { coin_id: 2, date: "2026-12-24", market_cap: null },
      { coin_id: 3, date: "2026-12-24", market_cap: 0 },
      { coin_id: 4, date: "2026-12-24", market_cap: -5 },
      { coin_id: 5, date: "2026-12-24", market_cap: Number.NaN },
    ]);
    expect([...map.keys()]).toEqual([1]);
    expect(map.get(1)).toEqual({ coinId: 1, marketCap: 120, date: "2026-12-24" });
  });
});

describe("loadLatestMarketCaps", () => {
  it("không có coinId thì không gọi DB", async () => {
    executeMock.mockClear();
    const result = await loadLatestMarketCaps([], "2026-12-24");
    expect(result.size).toBe(0);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("đọc kết quả SQL và trả map theo coinId", async () => {
    executeMock.mockClear();
    executeMock.mockResolvedValue({
      rows: [
        { coin_id: 38, date: "2026-12-24", market_cap: 40065066 },
        { coin_id: 250, date: "2026-12-24", market_cap: null },
      ],
    });
    const result = await loadLatestMarketCaps([38, 250], "2026-12-24");
    expect(result.get(38)).toEqual({
      coinId: 38,
      marketCap: 40065066,
      date: "2026-12-24",
    });
    expect(result.has(250)).toBe(false);
  });
});
