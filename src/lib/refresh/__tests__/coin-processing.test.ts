import { describe, expect, it, jest } from "@jest/globals";
import { runCoinProcessingStep } from "../steps/coin-processing";

function makeLogger() {
  const log = jest.fn();
  const warn = jest.fn();
  return { log, warn, logger: { log, warn } as unknown as Pick<Console, "log" | "warn"> };
}

describe("runCoinProcessingStep", () => {
  it("tổng hợp coin thành công/lỗi, thời gian và log đúng", async () => {
    const { log, warn, logger } = makeLogger();
    let tick = 0;
    const now = () => {
      tick += 1;
      return tick === 1 ? 10_000 : 17_000;
    };

    const result = await runCoinProcessingStep({
      activeCoins: [{ symbol: "ADA" }, { symbol: "SOL" }, { symbol: "JUNK" }],
      concurrency: 2,
      now,
      logger,
      processCoin: async (coin) =>
        coin.symbol === "JUNK"
          ? {
              symbol: "JUNK",
              success: false,
              error: "boom",
              futuresConfigured: true,
              futuresOk: false,
            }
          : {
              symbol: coin.symbol,
              success: true,
              futuresConfigured: true,
              futuresOk: true,
            },
    });

    expect(result.coinsProcessed).toBe(2);
    expect(result.errors).toEqual(["JUNK: boom"]);
    expect(result.durationSeconds).toBe(7);
    expect(result.derivativeCoverage.ok).toBe(2);
    expect(result.derivativeCoverage.expected).toBe(3);
    expect(result.derivativeCoverage.degraded).toBe(false);
    expect(log).toHaveBeenCalledWith(
      "[P6-PERF-03] Coin processing: 2/3 succeeded in 7s (concurrency=2)"
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("cảnh báo khi nguồn derivative suy giảm hoàn toàn", async () => {
    const { warn, logger } = makeLogger();
    const result = await runCoinProcessingStep({
      activeCoins: [{ symbol: "ADA" }, { symbol: "SOL" }],
      logger,
      processCoin: async (coin) => ({
        symbol: coin.symbol,
        success: true,
        futuresConfigured: true,
        futuresOk: false,
      }),
    });

    expect(result.derivativeCoverage.degraded).toBe(true);
    expect(result.derivativeCoverage.blocked).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("[DATA-QUALITY] Derivative source degraded");
  });

  it("dùng 'Unknown error' khi coin lỗi không có message", async () => {
    const { logger } = makeLogger();
    const result = await runCoinProcessingStep({
      activeCoins: [{ symbol: "ADA" }],
      logger,
      processCoin: async () => ({ symbol: "ADA", success: false }),
    });

    expect(result.coinsProcessed).toBe(0);
    expect(result.errors).toEqual(["ADA: Unknown error"]);
  });
});
