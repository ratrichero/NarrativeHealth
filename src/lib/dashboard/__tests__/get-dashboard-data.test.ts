jest.mock("@/db", () => ({ db: {} }));

import {
  buildNarrativeCoinLookup,
  buildNarrativeDigestItems,
  describeClusterEvent,
  toOpenPicks,
  type OpenPickRow,
} from "../get-dashboard-data";
import type { ClusterEvent } from "@/lib/market/cluster-history";
import type { NarrativeSummary } from "@/types";

function narrative(overrides: Partial<NarrativeSummary>): NarrativeSummary {
  return {
    id: 1,
    name: "RWA",
    healthScore: 50,
    previousScore: 50,
    scoreChange: 0,
    status: "NEUTRAL",
    coinCount: 3,
    topCoin: null,
    weakestCoin: null,
    avgConfidence: null,
    signal: null,
    ...overrides,
  };
}

function clusterEvent(overrides: Partial<ClusterEvent>): ClusterEvent {
  return {
    type: "weakening",
    at: "2026-11-27T07:00:00Z",
    side: "gainer",
    clusterId: "c1",
    label: "Cụm 06n0jo",
    size: 4,
    leader: "BLESS",
    avgChangePct: 2.1,
    deltaPct: 10.02,
    direction: "up",
    members: ["BLESS", "PUMP"],
    ...overrides,
  };
}

function pickRow(overrides: Partial<OpenPickRow> = {}): OpenPickRow {
  return {
    dataDate: "2026-11-27",
    symbol: "BLESS",
    direction: "BULLISH",
    entryMid: "1",
    tp1: "1.2",
    stopLoss: "0.9",
    currentPrice: "1.1",
    ...overrides,
  };
}

describe("buildNarrativeCoinLookup", () => {
  const coins = [{ id: 26, symbol: "BLESS", name: "Bless" }];

  it("uses health from dataDate, not from another day", () => {
    const lookup = buildNarrativeCoinLookup(
      coins,
      [
        { coinId: 26, date: "2026-11-26", healthScore: 10 },
        { coinId: 26, date: "2026-11-27", healthScore: 65.4 },
      ],
      "2026-11-27"
    );
    expect(lookup(26)).toEqual({ id: 26, symbol: "BLESS", name: "Bless", healthScore: 65.4 });
  });

  it("returns null (never 0) when the coin has no health row for dataDate", () => {
    const lookup = buildNarrativeCoinLookup(
      coins,
      [{ coinId: 26, date: "2026-11-26", healthScore: 10 }],
      "2026-11-27"
    );
    expect(lookup(26)).toBeNull();
    expect(lookup(99)).toBeNull();
    expect(lookup(null)).toBeNull();
  });
});

describe("buildNarrativeDigestItems", () => {
  it("keeps only movements >= 2 with known health, strongest change first", () => {
    const items = buildNarrativeDigestItems([
      narrative({ id: 2, name: "RWA", healthScore: 25, scoreChange: -5.4 }),
      narrative({ id: 3, name: "AI", healthScore: 70, scoreChange: 3.2 }),
      narrative({ id: 4, name: "DePIN", healthScore: 60, scoreChange: 0.1 }),
      narrative({ id: 5, name: "L2", healthScore: null, scoreChange: 2.5 }),
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      kind: "narrative",
      text: "RWA giảm 5.4 điểm sức khoẻ (còn 25).",
      href: "/narrative/2",
    });
    expect(items[1].text).toBe("AI tăng 3.2 điểm sức khoẻ (còn 70).");
  });

  it("returns an empty list when nothing moved enough", () => {
    expect(buildNarrativeDigestItems([narrative({ scoreChange: 0.5 })])).toEqual([]);
  });
});

describe("describeClusterEvent", () => {
  it("does not duplicate the 'Cụm' prefix and drops the sign", () => {
    expect(describeClusterEvent(clusterEvent({}))).toEqual({
      kind: "cluster",
      text: "Cụm 06n0jo yếu đi 10.02% trong lượt quét gần nhất.",
      href: "/radar",
    });
  });

  it("describes leader changes and brand-new clusters", () => {
    expect(
      describeClusterEvent(
        clusterEvent({ type: "leader-change", previousLeader: "PUMP", leader: "BLESS" })
      ).text
    ).toBe("Cụm 06n0jo đổi leader: PUMP → BLESS.");
    expect(
      describeClusterEvent(clusterEvent({ type: "new", label: "Cụm TOPMC", leader: null })).text
    ).toBe("Cụm TOPMC mới xuất hiện (4 coin, leader —).");
  });
});

describe("toOpenPicks", () => {
  const today = "2026-12-01";

  it("computes changes from entry, distance to TP1/SL and days open", () => {
    const { picks, anomalies } = toOpenPicks([pickRow()], today);
    expect(anomalies).toBe(0);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({
      dataDate: "2026-11-27",
      symbol: "BLESS",
      direction: "BULLISH",
      entryMid: 1,
      currentPrice: 1.1,
      pctFromEntry: 10,
      tp1Pct: 9.09,
      slPct: -18.18,
      daysOpen: 4,
    });
  });

  it("hides picks whose price is >4x (or <1/4) the entry and counts them", () => {
    const { picks, anomalies } = toOpenPicks(
      [
        pickRow({ entryMid: "0.017109", currentPrice: "0.2892", tp1: "0.0236", stopLoss: "0.012" }),
        pickRow({ symbol: "OK", entryMid: "2", currentPrice: "1" }),
      ],
      today
    );
    expect(anomalies).toBe(1);
    expect(picks.map((p) => p.symbol)).toEqual(["OK"]);
  });

  it("keeps picks with missing price but leaves percentages null", () => {
    const { picks, anomalies } = toOpenPicks([pickRow({ currentPrice: null })], today);
    expect(anomalies).toBe(0);
    expect(picks[0].currentPrice).toBeNull();
    expect(picks[0].pctFromEntry).toBeNull();
    expect(picks[0].tp1Pct).toBeNull();
  });
});
