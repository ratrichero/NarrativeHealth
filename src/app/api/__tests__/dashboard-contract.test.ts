import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/dashboard/get-dashboard-data", () => ({
  getDashboardDataCached: jest.fn(),
}));

import { getDashboardDataCached } from "@/lib/dashboard/get-dashboard-data";
import { GET } from "@/app/api/dashboard/route";

const mockedGet = getDashboardDataCached as jest.MockedFunction<typeof getDashboardDataCached>;

const sample = {
  date: "2026-11-30",
  dataAsOf: "2026-11-29",
  dataIsStale: true,
  narratives: [],
  sourceStatus: {
    binanceSpot: { status: "OK", lastSuccess: null, recordsCollected: 0 },
    binanceFutures: { status: "OK", lastSuccess: null, recordsCollected: 0 },
    coingecko: { status: "OK", lastSuccess: null, recordsCollected: 0 },
    lastUpdate: "2026-11-30T00:00:00.000Z",
  },
  topMovers: [],
  weakestCoins: [],
  alertCount: 0,
  digest: [],
  openPicks: [],
  openPicksAnomalies: 0,
  openPickOutcomes: { tp1: 0, tp2: 0, sl: 0, expired: 0, total: 0 },
  lastUpdate: "2026-11-30T00:00:00.000Z",
} as Awaited<ReturnType<typeof getDashboardDataCached>>;

beforeEach(() => {
  mockedGet.mockReset();
});

describe("GET /api/dashboard contract", () => {
  it("wraps the cached loader payload and forbids client caching", async () => {
    mockedGet.mockResolvedValueOnce(sample);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ success: true, data: sample });
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it("returns a JSON 500 instead of throwing", async () => {
    mockedGet.mockRejectedValueOnce(new Error("db down"));
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      error: "Failed to fetch dashboard data",
    });
  });
});
