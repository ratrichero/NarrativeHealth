import { describe, expect, it } from "@jest/globals";
import {
  buildXrpEscrowEntries,
  defillamaSlugCandidates,
  mapDefillamaDataset,
  mapPatternPlusRows,
  type DefiLlamaDataset,
} from "../unlocks";

const NOW = new Date("2026-12-22T10:00:00Z");

describe("defillamaSlugCandidates", () => {
  it("ưu tiên override và sinh slug từ tên coin, coingeckoId, protocol", () => {
    const slugs = defillamaSlugCandidates(
      "THE",
      "THENA",
      "thena",
      [
        { symbol: "THE", slug: "thena-v1", name: "THENA V1", gecko_id: "thena" },
        { symbol: "OTHER", slug: "other", name: "Other" },
      ],
      { THE: "custom-thena" }
    );
    expect(slugs[0]).toBe("custom-thena");
    expect(slugs).toContain("thena");
    expect(slugs).not.toContain("other");
  });

  it("bỏ hậu tố phiên bản/amm để ra slug emissions", () => {
    const slugs = defillamaSlugCandidates(
      "CAKE",
      "PancakeSwap",
      null,
      [{ symbol: "CAKE", slug: "pancakeswap-amm-v3", name: "PancakeSwap AMM V3" }],
      {}
    );
    expect(slugs).toContain("pancakeswap");
  });

  it("có alias sẵn TON=ton, LISTA=lista-dao; env override vẫn ưu tiên", () => {
    expect(defillamaSlugCandidates("TON", "Toncoin", "the-open-network", [], {})).toContain(
      "ton"
    );
    expect(defillamaSlugCandidates("LISTA", "Lista", "lista", [], {})).toContain(
      "lista-dao"
    );
    const override = defillamaSlugCandidates("TON", "Toncoin", null, [], { TON: "custom" });
    expect(override[0]).toBe("custom");
    expect(override).toContain("ton");
  });
});

describe("mapPatternPlusRows", () => {
  const tracked = [
    { symbol: "IO", name: "io.net", coingeckoId: "io-net" },
    { symbol: "ADA", name: "Cardano", coingeckoId: "cardano" },
    { symbol: "XRP", name: "XRP", coingeckoId: "ripple" },
  ];

  it("chỉ map coin chưa được phủ, khớp theo tên/coingeckoId, ghi nguồn PatternPlus", () => {
    const rows = [
      {
        date: "2027-01-01",
        token: "io-io-net",
        symbol: "IO",
        name: "io.net",
        amount: 10_100_000,
        pct_total: 1.26,
        categories: ["Investors"],
        types: ["cliff"],
      },
      // Trùng symbol ADA nhưng là token khác → phải bỏ.
      {
        date: "2027-01-01",
        token: "ada-ada-the-dog",
        symbol: "ADA",
        name: "ADA The Dog",
        amount: 1_000,
        pct_total: 0.5,
      },
      // Ngoài cửa sổ 45 ngày.
      {
        date: "2027-06-01",
        token: "io-io-net",
        symbol: "IO",
        name: "io.net",
        amount: 1_000,
        pct_total: 0.01,
      },
    ];
    const entries = mapPatternPlusRows(rows, tracked, new Set(["XRP"]), NOW, 45);
    expect(entries).toHaveLength(1);
    expect(entries[0].symbol).toBe("IO");
    expect(entries[0].eventDate).toBe("2027-01-01");
    expect(entries[0].riskLevel).toBe("MEDIUM");
    expect(entries[0].riskScore).toBe(50);
    expect(entries[0].description).toContain("1.26% of total supply");
    expect(entries[0].description).toContain("Data: PatternPlus");
    expect(entries[0].sourceUrl).toBe("https://pattern.plus/token/io-io-net");
    expect(entries[0].expiresAt).toBe("2027-01-02");
  });
});

describe("buildXrpEscrowEntries", () => {
  it("sinh ngày 1 hằng tháng trong cửa sổ 45 ngày, 1% max supply → MEDIUM", () => {
    const entries = buildXrpEscrowEntries(NOW, 45);
    expect(entries.map((e) => e.eventDate)).toEqual(["2027-01-01", "2027-02-01"]);
    expect(entries[0].symbol).toBe("XRP");
    expect(entries[0].riskLevel).toBe("MEDIUM");
    expect(entries[0].description).toContain("1,000,000,000 XRP");
    expect(entries[0].sourceUrl).toContain("xrp-insights.com");
  });
});

describe("mapDefillamaDataset", () => {
  const baseDataset = (overrides: Partial<DefiLlamaDataset> = {}): DefiLlamaDataset => ({
    gecko_id: "venus",
    supplyMetrics: { maxSupply: 1_000_000 },
    metadata: {
      unlockEvents: [
        {
          timestamp: Math.floor(Date.parse("2026-12-25T00:00:00Z") / 1000),
          cliffAllocations: [
            { recipient: "Team", category: "insiders", unlockType: "cliff", amount: 60_000 },
            { recipient: "Incentives", category: "farming", unlockType: "cliff", amount: 500_000 },
          ],
          linearAllocations: [
            { recipient: "Ecosystem", category: "noncirculating", unlockType: "linear", amount: 4_000 },
          ],
        },
        {
          timestamp: Math.floor(Date.parse("2026-12-22T00:00:00Z") / 1000),
          cliffAllocations: [
            { recipient: "Team", category: "insiders", unlockType: "cliff", amount: 5_000 },
          ],
        },
        {
          timestamp: Math.floor(Date.parse("2027-06-01T00:00:00Z") / 1000),
          cliffAllocations: [
            { recipient: "Team", category: "insiders", unlockType: "cliff", amount: 9_000 },
          ],
        },
      ],
    },
    ...overrides,
  });

  it("lọc incentives, gộp theo ngày, tính % max supply và bỏ ngoài cửa sổ", () => {
    const entries = mapDefillamaDataset("VENUS", baseDataset(), NOW, 45);
    expect(entries.map((e) => e.eventDate)).toEqual(["2026-12-22", "2026-12-25"]);

    const day = entries.find((e) => e.eventDate === "2026-12-25")!;
    expect(day.symbol).toBe("VENUS");
    expect(day.title).toBe("VENUS cliff/linear unlock");
    expect(day.description).toContain("64,000 tokens");
    expect(day.description).toContain("6.40% of max supply");
    expect(day.riskLevel).toBe("CRITICAL");
    expect(day.description).not.toContain("Incentives");
    expect(day.sourceUrl).toBe("https://defillama.com/unlocks");
    expect(day.expiresAt).toBe("2026-12-26");
  });

  it("giữ khoản category farming có tên quỹ khóa thật (TON Believers Fund)", () => {
    const dataset = baseDataset({
      gecko_id: "the-open-network",
      supplyMetrics: { maxSupply: 5_066_470_400 },
      metadata: {
        unlockEvents: [
          {
            timestamp: Math.floor(Date.parse("2026-12-23T00:00:00Z") / 1000),
            cliffAllocations: [
              {
                recipient: "TON Believers Fund",
                category: "farming",
                unlockType: "cliff",
                amount: 36_583_333.33,
              },
            ],
          },
          {
            timestamp: Math.floor(Date.parse("2026-12-24T00:00:00Z") / 1000),
            cliffAllocations: [
              {
                recipient: "Liquidity Mining Rewards",
                category: "farming",
                unlockType: "cliff",
                amount: 1_000_000,
              },
            ],
          },
        ],
      },
    });
    const entries = mapDefillamaDataset("TON", dataset, NOW, 45);
    expect(entries.map((e) => e.eventDate)).toEqual(["2026-12-23"]);
    expect(entries[0].description).toContain("TON Believers Fund");
    expect(entries[0].riskLevel).toBe("LOW");
  });

  it("gộp unlock LOW rải rác hằng ngày theo tháng khi có ≥ 7 ngày LOW", () => {
    const start = Date.parse("2026-12-23T00:00:00Z");
    const events = Array.from({ length: 10 }, (_, i) => ({
      timestamp: Math.floor((start + i * 86_400_000) / 1000),
      cliffAllocations: [
        {
          recipient: "R&D & Ecosystem",
          category: "ecosystem",
          unlockType: "cliff",
          amount: 100_000,
        },
      ],
    }));
    const entries = mapDefillamaDataset(
      "TIA",
      {
        supplyMetrics: { maxSupply: 1_000_000_000 },
        metadata: { unlockEvents: events },
      },
      NOW,
      45
    );
    // 9 ngày trong tháng 12 (23–31) + 1 ngày tháng 1.
    expect(entries.map((e) => e.eventDate)).toEqual(["2026-12-01", "2027-01-01"]);
    const dec = entries[0];
    expect(dec.title).toBe("TIA recurring cliff unlock (2026-12)");
    expect(dec.riskLevel).toBe("LOW");
    expect(dec.expiresAt).toBe("2027-01-01");
    expect(dec.description).toContain("900,000 tokens");
    expect(dec.description).toContain("0.09% of max supply");
    expect(dec.description).toContain("gộp 9 ngày LOW");
    expect(entries[1].expiresAt).toBe("2027-02-01");
  });

  it("không gộp khi dưới 7 ngày LOW (giữ từng ngày)", () => {
    const start = Date.parse("2026-12-23T00:00:00Z");
    const events = Array.from({ length: 4 }, (_, i) => ({
      timestamp: Math.floor((start + i * 86_400_000) / 1000),
      cliffAllocations: [
        { recipient: "Team", category: "insiders", unlockType: "cliff", amount: 100_000 },
      ],
    }));
    const entries = mapDefillamaDataset(
      "XYZ",
      { supplyMetrics: { maxSupply: 1_000_000_000 }, metadata: { unlockEvents: events } },
      NOW,
      45
    );
    expect(entries.map((e) => e.eventDate)).toEqual([
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
    ]);
  });

  it("bỏ toàn bộ dataset incentivesOnly", () => {
    expect(
      mapDefillamaDataset("CAKE", baseDataset({ metadata: { incentivesOnly: true } }), NOW, 45)
    ).toEqual([]);
  });

  it("thiếu maxSupply thì dùng risk mặc định MEDIUM", () => {
    const entries = mapDefillamaDataset(
      "VENUS",
      baseDataset({ supplyMetrics: null }),
      NOW,
      45
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0].riskLevel).toBe("MEDIUM");
    expect(entries[0].description).not.toContain("max supply");
  });
});
