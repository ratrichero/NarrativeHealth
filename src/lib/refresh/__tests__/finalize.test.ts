import { describe, expect, it } from "@jest/globals";
import type { DerivativeCoverage } from "@/lib/p6/ingestion/source-degradation";
import {
  buildGlobalSourceStatusRows,
  buildRefreshCompletionDetails,
} from "../steps/finalize";

function coverage(overrides: Partial<DerivativeCoverage> = {}): DerivativeCoverage {
  return {
    expected: 2,
    ok: 2,
    missing: 0,
    coverage: 1,
    threshold: 0.5,
    degraded: false,
    blocked: false,
    reason: null,
    missingSymbols: [],
    ...overrides,
  };
}

describe("buildGlobalSourceStatusRows", () => {
  const now = new Date("2026-12-16T01:02:03.000Z");

  it("đánh dấu OK cho nguồn có coin cấu hình và futures coverage đủ", () => {
    const rows = buildGlobalSourceStatusRows({
      activeCoins: [
        { binanceSpotSymbol: "ADAUSDT", coingeckoId: "cardano" },
        { binanceSpotSymbol: null, coingeckoId: null },
      ],
      coinsProcessed: 2,
      derivativeCoverage: coverage({ expected: 2, ok: 2 }),
      now,
    });

    expect(rows.map((row) => [row.source, row.status, row.lastSuccess])).toEqual([
      ["binance_spot", "OK", now],
      ["binance_futures", "OK", now],
      ["coingecko", "OK", now],
    ]);
    expect(rows[0].recordsCollected).toBe(2);
    expect(rows[1].recordsCollected).toBe(2);
    expect(rows[1].errorMessage).toBeNull();
  });

  it("đánh dấu FAILED khi không có coin cấu hình nguồn", () => {
    const rows = buildGlobalSourceStatusRows({
      activeCoins: [{ binanceSpotSymbol: null, coingeckoId: null }],
      coinsProcessed: 1,
      derivativeCoverage: coverage({ expected: 0, ok: 0 }),
      now,
    });

    expect(rows.map((row) => [row.source, row.status, row.lastSuccess])).toEqual([
      ["binance_spot", "FAILED", null],
      ["binance_futures", "OK", now],
      ["coingecko", "FAILED", null],
    ]);
  });

  it("futures degraded → PARTIAL và có errorMessage; blocked → FAILED", () => {
    const degraded = buildGlobalSourceStatusRows({
      activeCoins: [{ binanceSpotSymbol: "ADAUSDT", coingeckoId: "cardano" }],
      coinsProcessed: 1,
      derivativeCoverage: coverage({
        expected: 2,
        ok: 1,
        missing: 1,
        coverage: 0.5,
        degraded: true,
        reason: "futures_partial",
        missingSymbols: ["SOL"],
      }),
      now,
    });
    const futures = degraded.find((row) => row.source === "binance_futures");
    expect(futures?.status).toBe("PARTIAL");
    expect(futures?.lastSuccess).toBeNull();
    expect(futures?.recordsCollected).toBe(1);
    expect(futures?.errorMessage).toContain("Derivative source degraded");

    const blocked = buildGlobalSourceStatusRows({
      activeCoins: [{ binanceSpotSymbol: "ADAUSDT", coingeckoId: "cardano" }],
      coinsProcessed: 1,
      derivativeCoverage: coverage({
        expected: 2,
        ok: 0,
        missing: 2,
        coverage: 0,
        degraded: true,
        blocked: true,
        reason: "futures_unavailable",
        missingSymbols: ["ADA", "SOL"],
      }),
      now,
    });
    expect(blocked.find((row) => row.source === "binance_futures")?.status).toBe("FAILED");
  });
});

describe("buildRefreshCompletionDetails", () => {
  it("gói errors, scope, indicator và dataQuality", () => {
    const details = buildRefreshCompletionDetails({
      errors: ["ADA: timeout"],
      businessDate: "2026-12-16",
      derivativeCoverage: coverage({
        expected: 2,
        ok: 1,
        missing: 1,
        coverage: 0.5,
        degraded: true,
        reason: "futures_partial",
        missingSymbols: ["SOL"],
      }),
    });

    expect(details.errors).toEqual(["ADA: timeout"]);
    expect(details.scope).toBe("global");
    expect(details.indicator).toEqual({
      businessDate: "2026-12-16",
      note: "Indicator tracking moved into per-coin processor (P6-PERF-03)",
    });
    expect(details.dataQuality).toMatchObject({
      derivative: { expected: 2, ok: 1, degraded: true, reason: "futures_partial" },
    });
  });

  it("cho phép ghi đè scope", () => {
    const details = buildRefreshCompletionDetails({
      errors: [],
      businessDate: "2026-12-16",
      derivativeCoverage: coverage(),
      scope: "global",
    });
    expect(details.scope).toBe("global");
  });

  it("ghi kết quả P6 downstream không chặn vào details", () => {
    const details = buildRefreshCompletionDetails({
      errors: [],
      businessDate: "2026-12-16",
      derivativeCoverage: coverage(),
      p6Downstream: { status: "FAILED", error: "boom" },
    });
    expect(details.p6Downstream).toEqual({ status: "FAILED", error: "boom" });

    const partial = buildRefreshCompletionDetails({
      errors: [],
      businessDate: "2026-12-16",
      derivativeCoverage: coverage(),
      p6Downstream: {
        status: "PARTIAL",
        regimeCount: 1,
        warningCount: 0,
        summaryCount: 1,
        entityCount: 2,
        succeededEntityCount: 1,
        failedEntityCount: 1,
        failureCount: 1,
        failures: [
          { entityType: "coin", entityId: 2, stage: "ENTITY", message: "DB failure" },
        ],
      },
    });
    expect(partial.p6Downstream).toEqual(
      expect.objectContaining({ status: "PARTIAL", failedEntityCount: 1, failureCount: 1 })
    );

    const without = buildRefreshCompletionDetails({
      errors: [],
      businessDate: "2026-12-16",
      derivativeCoverage: coverage(),
    });
    expect(without).not.toHaveProperty("p6Downstream");
  });
});
