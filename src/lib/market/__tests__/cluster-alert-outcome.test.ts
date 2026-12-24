// RADAR-CLUSTER-OUTCOME: log alert cụm + chấm return equal-weight.

import { describe, expect, it, jest } from "@jest/globals";
import {
  basketAvgReturnPct,
  buildClusterAlertLogRow,
  closePriceAt,
  clusterAlertEventKey,
  clusterOutcomeWin,
  evaluateClusterMemberReturn,
  summarizeClusterAlertHistory,
  type ClusterAlertHistoryRawRow,
} from "@/lib/market/cluster-alert-outcome";
import type { ClusterEvent } from "@/lib/market/cluster-history";
import type { KlineData } from "@/lib/collectors/binance";

jest.mock("@/db", () => ({ db: {} }));

const event: ClusterEvent = {
  type: "new",
  at: "2026-12-23T10:00:00.000Z",
  side: "gainer",
  clusterId: "cluster-ai-abc",
  label: "AI",
  size: 3,
  leader: "wif",
  avgChangePct: 5.2,
  direction: "up",
  members: ["wif", "TAO", "FET"],
};

describe("cluster alert log", () => {
  it("event key ổn định theo side/cluster/type/at", () => {
    expect(clusterAlertEventKey(event)).toBe(
      "gainer|cluster-ai-abc|new|2026-12-23T10:00:00.000Z"
    );
  });

  it("dựng row log: uppercase member, lọc giá/hướng/channels hợp lệ", () => {
    const row = buildClusterAlertLogRow({
      event,
      tier: "ACTIONABLE",
      channels: ["webhook", "telegram", "webhook"],
      prices: { wif: 2, TAO: 3, FET: 0, BAD: Number.NaN } as Record<string, number>,
      btcPrice: 92000,
      loggedAt: new Date("2026-12-23T10:00:05.000Z"),
    });
    expect(row).toMatchObject({
      side: "gainer",
      clusterId: "cluster-ai-abc",
      label: "AI",
      tier: "ACTIONABLE",
      direction: "up",
      leader: "WIF",
      members: ["WIF", "TAO", "FET"],
      channels: ["webhook", "telegram"],
      entryPrices: { WIF: 2, TAO: 3 },
      btcPrice: 92000,
    });
  });
});

describe("cluster outcome", () => {
  it("return trung bình equal-weight và bỏ giá trị không hợp lệ", () => {
    expect(basketAvgReturnPct([5, 1, -3])).toBe(1);
    expect(basketAvgReturnPct([Number.NaN, 2])).toBe(2);
    expect(basketAvgReturnPct([])).toBeNull();
  });

  it("win theo hướng: up thắng khi >0, down thắng khi <0, 0 thì null", () => {
    expect(clusterOutcomeWin("up", 2)).toBe(true);
    expect(clusterOutcomeWin("up", -2)).toBe(false);
    expect(clusterOutcomeWin("down", -2)).toBe(true);
    expect(clusterOutcomeWin("down", 2)).toBe(false);
    expect(clusterOutcomeWin("up", 0)).toBeNull();
    expect(clusterOutcomeWin("up", null)).toBeNull();
  });

  it("return member từ entry tới close cuối trong cửa sổ horizon", () => {
    const hour = 3_600_000;
    const candles = [
      { openTime: 0, close: 100 },
      { openTime: hour, close: 110 },
      { openTime: 2 * hour, close: 120 },
    ] as unknown as KlineData[];
    expect(closePriceAt(candles, hour)).toBe(110);
    expect(closePriceAt(candles, hour - 1)).toBe(100);
    expect(closePriceAt([], 0)).toBeNull();

    // Entry 100, close cuối trước mốc 4h = 120 → +20%.
    expect(evaluateClusterMemberReturn(candles, 100, 0, 4 * hour)).toBeCloseTo(20, 6);
    // Không có nến trong cửa sổ hoặc entry hỏng → null.
    expect(evaluateClusterMemberReturn(candles, 100, 30 * hour, 31 * hour)).toBeNull();
    expect(evaluateClusterMemberReturn(candles, null, 0, 4 * hour)).toBeNull();
  });
});

describe("cluster alert history", () => {
  it("gộp win rate theo hướng × horizon, sắp xếp up trước rồi theo horizon", () => {
    const rows: ClusterAlertHistoryRawRow[] = [
      {
        direction: "down",
        horizon: "24h",
        n: 4,
        wins: 3,
        avgEdgePct: 2.345,
        avgRelativeEdgePct: 1.2,
      },
      {
        direction: "up",
        horizon: "4h",
        n: 5,
        wins: 99,
        avgEdgePct: null,
        avgRelativeEdgePct: null,
      },
      { direction: "up", horizon: "24h", n: 0, wins: 0, avgEdgePct: 1, avgRelativeEdgePct: 1 },
    ];
    const cells = summarizeClusterAlertHistory(rows);
    expect(cells.map((c) => `${c.direction}|${c.horizon}`)).toEqual([
      "up|4h",
      "down|24h",
    ]);
    expect(cells[0]).toMatchObject({ n: 5, wins: 5, hitRate: 100, avgEdgePct: null });
    expect(cells[1]).toMatchObject({
      n: 4,
      wins: 3,
      hitRate: 75,
      avgEdgePct: 2.35,
      avgRelativeEdgePct: 1.2,
    });
  });
});
