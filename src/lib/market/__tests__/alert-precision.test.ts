// RADAR-ALERT-PRECISION + tier cho state/cluster alert (Giai đoạn 0–1).

import { describe, expect, it } from "@jest/globals";
import {
  CLUSTER_PRECISION_MIN_SAMPLE,
  PRECISION_MIN_SAMPLE,
  summarizeAlertPrecision,
  suppressedTelegramTiers,
  type AlertPrecisionAggregate,
} from "@/lib/market/alert-precision";
import {
  classifyClusterAlertTier,
  classifyStateAlertTier,
} from "@/lib/market/alerts";
import type { ClusterEvent } from "@/lib/market/cluster-history";

describe("summarizeAlertPrecision", () => {
  it("tính hit-rate + Wilson CI, sắp xếp tier rồi horizon", () => {
    const aggregates: AlertPrecisionAggregate[] = [
      { tier: "WATCH", horizon: "24h", n: 4, wins: 1, avgEdgePct: 0.5 },
      { tier: "URGENT", horizon: "24h", n: 10, wins: 5, avgEdgePct: 1.234 },
      { tier: "URGENT", horizon: "1h", n: 10, wins: 4, avgEdgePct: -0.2 },
    ];

    const summary = summarizeAlertPrecision(aggregates, [], 30);

    expect(summary.cells.map((c) => `${c.tier}|${c.horizon}`)).toEqual([
      "URGENT|1h",
      "URGENT|24h",
      "WATCH|24h",
    ]);
    const urgent24 = summary.cells[1];
    expect(urgent24.n).toBe(10);
    expect(urgent24.wins).toBe(5);
    expect(urgent24.hitRate).toBe(50);
    expect(urgent24.ciLow).not.toBeNull();
    expect(urgent24.ciHigh).not.toBeNull();
    expect(urgent24.ciLow!).toBeLessThan(50);
    expect(urgent24.ciHigh!).toBeGreaterThan(50);
    expect(urgent24.avgEdgePct).toBe(1.23);
    expect(urgent24.reliable).toBe(false);
  });

  it("chỉ gắn cờ belowCoinFlip khi đủ mẫu và CI trên < 50%", () => {
    const bad: AlertPrecisionAggregate = {
      tier: "ACTIONABLE",
      horizon: "24h",
      n: PRECISION_MIN_SAMPLE,
      wins: 2,
      avgEdgePct: -1,
    };
    const summary = summarizeAlertPrecision([bad]);
    expect(summary.cells[0].reliable).toBe(true);
    expect(summary.cells[0].belowCoinFlip).toBe(true);

    const small = summarizeAlertPrecision([{ ...bad, n: PRECISION_MIN_SAMPLE - 1 }]);
    expect(small.cells[0].reliable).toBe(false);
    expect(small.cells[0].belowCoinFlip).toBe(false);
  });

  it("bỏ aggregate n<=0, kẹp wins vào [0, n], giữ coverage đã sắp xếp", () => {
    const summary = summarizeAlertPrecision(
      [
        { tier: "URGENT", horizon: "4h", n: 0, wins: 0, avgEdgePct: null },
        { tier: "URGENT", horizon: "24h", n: 3, wins: 99, avgEdgePct: null },
      ],
      [
        { tier: "UNKNOWN", sent: 9, linked: 0 },
        { tier: "URGENT", sent: 5, linked: 4 },
      ],
      30
    );
    expect(summary.cells).toHaveLength(1);
    expect(summary.cells[0].wins).toBe(3);
    expect(summary.cells[0].hitRate).toBe(100);
    expect(summary.coverage).toEqual([
      { tier: "URGENT", sent: 5, linked: 4 },
      { tier: "UNKNOWN", sent: 9, linked: 0 },
    ]);
  });

  it("không có dữ liệu → cells/coverage rỗng", () => {
    const summary = summarizeAlertPrecision([], []);
    expect(summary).toEqual({
      windowDays: 30,
      cells: [],
      coverage: [],
      clusterCells: [],
      clusterCoverage: [],
    });
  });

  it("tách clusterCells/clusterCoverage, không trộn với alert row", () => {
    const summary = summarizeAlertPrecision(
      [{ tier: "ACTIONABLE", horizon: "24h", n: 10, wins: 6, avgEdgePct: 1 }],
      [{ tier: "ACTIONABLE", sent: 10, linked: 10 }],
      30,
      [
        {
          tier: "ACTIONABLE",
          horizon: "24h",
          n: CLUSTER_PRECISION_MIN_SAMPLE,
          wins: 4,
          avgEdgePct: -2,
        },
      ],
      [{ tier: "CLUSTER", sent: 25, linked: 20 }]
    );
    expect(summary.cells[0].belowCoinFlip).toBe(false);
    expect(summary.clusterCells[0].belowCoinFlip).toBe(true);
    expect(summary.clusterCoverage).toEqual([{ tier: "CLUSTER", sent: 25, linked: 20 }]);
  });
});

describe("suppressedTelegramTiers (R2)", () => {
  it("chỉ khoá tier có cell reliable + belowCoinFlip; mẫu mỏng hoặc CI chứa 50% thì thả", () => {
    const summary = summarizeAlertPrecision([
      { tier: "ACTIONABLE", horizon: "4h", n: 20, wins: 2, avgEdgePct: -1 },
      { tier: "WATCH", horizon: "4h", n: 25, wins: 2, avgEdgePct: -1 },
      { tier: "URGENT", horizon: "4h", n: 19, wins: 1, avgEdgePct: -1 },
      { tier: "URGENT", horizon: "24h", n: 20, wins: 8, avgEdgePct: 0 },
    ]);
    expect([...suppressedTelegramTiers(summary)]).toEqual(["ACTIONABLE", "WATCH"]);
    expect([...suppressedTelegramTiers(null)]).toEqual([]);
  });

  it("clusterCells khoá tier khi đủ ngưỡng cụm 30, chưa đủ thì thả", () => {
    const thin = summarizeAlertPrecision([], [], 30, [
      { tier: "ACTIONABLE", horizon: "4h", n: 29, wins: 2, avgEdgePct: -1 },
    ]);
    expect(thin.clusterCells[0].reliable).toBe(false);
    expect([...suppressedTelegramTiers(thin)]).toEqual([]);

    const enough = summarizeAlertPrecision([], [], 30, [
      {
        tier: "ACTIONABLE",
        horizon: "4h",
        n: CLUSTER_PRECISION_MIN_SAMPLE,
        wins: 2,
        avgEdgePct: -1,
      },
    ]);
    expect(enough.clusterCells[0].reliable).toBe(true);
    expect([...suppressedTelegramTiers(enough)]).toEqual(["ACTIONABLE"]);
  });
});

describe("tier cho state/cluster alert", () => {
  it("state: invalidation luôn URGENT; entry-zone/missed theo score", () => {
    expect(classifyStateAlertTier("invalidation", 10)).toBe("URGENT");
    expect(classifyStateAlertTier("invalidation", null)).toBe("URGENT");
    expect(classifyStateAlertTier("entry-zone", 90)).toBe("URGENT");
    expect(classifyStateAlertTier("entry-zone", 78)).toBe("ACTIONABLE");
    expect(classifyStateAlertTier("missed-entry", 65)).toBe("WATCH");
    expect(classifyStateAlertTier("entry-zone", null)).toBe("WATCH");
    expect(classifyStateAlertTier("entry-zone", Number.NaN)).toBe("WATCH");
  });

  it("cluster: new/leader-change ACTIONABLE; strengthening/weakening WATCH", () => {
    const base: ClusterEvent = {
      type: "new",
      at: "2026-12-18T00:00:00.000Z",
      side: "gainer",
      clusterId: "c1",
      label: "AI",
      size: 4,
      leader: "A",
      avgChangePct: 5,
      direction: "up",
      members: ["A", "B"],
    };
    expect(classifyClusterAlertTier(base)).toBe("ACTIONABLE");
    expect(classifyClusterAlertTier({ ...base, type: "leader-change" })).toBe("ACTIONABLE");
    expect(classifyClusterAlertTier({ ...base, type: "strengthening" })).toBe("WATCH");
    expect(classifyClusterAlertTier({ ...base, type: "weakening" })).toBe("WATCH");
  });
});
