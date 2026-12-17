import { describe, expect, it, jest } from "@jest/globals";
import {
  runP3PostRefreshStep,
  runP5PostRefreshStep,
  type P3LoopResultLike,
} from "../steps/post-refresh";

function makeLogger() {
  const log = jest.fn();
  const warn = jest.fn();
  const error = jest.fn();
  return {
    log,
    warn,
    error,
    logger: { log, warn, error } as unknown as Pick<Console, "log" | "warn" | "error">,
  };
}

describe("runP3PostRefreshStep", () => {
  it("log kết quả lượt chạy", async () => {
    const { log, warn, logger } = makeLogger();
    const result: P3LoopResultLike = {
      executed: 2,
      skipped: 1,
      notEligible: 0,
      failed: 0,
      window: "7D",
      outcomes: [],
    };

    await runP3PostRefreshStep({ runP3ExecutionLoop: async () => result, logger });

    expect(log).toHaveBeenCalledWith(
      "[P3] Post-refresh execution loop: executed=2 skipped=1 notEligible=0 failed=0 window=7D"
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("log lý do narrative fail nhưng không ném lỗi", async () => {
    const { warn, logger } = makeLogger();
    const seen: P3LoopResultLike[] = [];
    const alertP3Failure = jest.fn(async (result: P3LoopResultLike) => {
      seen.push(result);
      return 1;
    });
    await runP3PostRefreshStep({
      runP3ExecutionLoop: async () => ({
        executed: 0,
        skipped: 0,
        notEligible: 0,
        failed: 1,
        window: "7D",
        outcomes: [{ action: "failed", narrativeId: 7, error: "insufficient history" }],
      }),
      alertP3Failure,
      logger,
    });

    expect(warn).toHaveBeenCalledWith(
      "[P3] Post-refresh failed reasons: narrative 7: insufficient history"
    );
    expect(alertP3Failure).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ failed: 1, window: "7D" });
  });

  it("không gửi cảnh báo khi không có narrative fail", async () => {
    const { logger } = makeLogger();
    const alertP3Failure = jest.fn(async (_result: P3LoopResultLike) => 0);
    await runP3PostRefreshStep({
      runP3ExecutionLoop: async () => ({
        executed: 1,
        skipped: 0,
        notEligible: 0,
        failed: 0,
        window: "7D",
        outcomes: [{ action: "executed", narrativeId: 3 }],
      }),
      alertP3Failure,
      logger,
    });

    expect(alertP3Failure).not.toHaveBeenCalled();
  });

  it("cảnh báo lỗi không làm hỏng refresh", async () => {
    const { warn, logger } = makeLogger();
    await expect(
      runP3PostRefreshStep({
        runP3ExecutionLoop: async () => ({
          executed: 0,
          skipped: 0,
          notEligible: 0,
          failed: 1,
          window: "7D",
          outcomes: [{ action: "failed", narrativeId: 4, error: "boom" }],
        }),
        alertP3Failure: async () => {
          throw new Error("telegram down");
        },
        logger,
      })
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "[OPS-HEALTH] Không gửi được cảnh báo P3 fail (post-refresh):",
      "telegram down"
    );
  });

  it("nuốt lỗi của runner để không phá refresh", async () => {
    const { error, logger } = makeLogger();
    await expect(
      runP3PostRefreshStep({
        runP3ExecutionLoop: async () => {
          throw new Error("p3 down");
        },
        logger,
      })
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      "[P3] Post-refresh execution loop failed (non-blocking):",
      expect.any(Error)
    );
  });
});

describe("runP5PostRefreshStep", () => {
  it("đếm đúng success/failed/skipped/degradedSkip và cô lập lỗi từng narrative", async () => {
    const { log, error, logger } = makeLogger();
    const evaluate = jest.fn(async (narrativeId: number) => {
      if (narrativeId === 4) {
        return { error: { stage: "persist", message: "bad write" } };
      }
      if (narrativeId === 5) {
        throw new Error("adapter crash");
      }
      return {};
    });

    const summary = await runP5PostRefreshStep({
      activeNarratives: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }],
      getP4DecisionSupport: async (narrativeId) => {
        if (narrativeId === 1) return null;
        if (narrativeId === 2) return { status: "DEGRADED", asOf: "2026-12-16T00:00:00Z" };
        return { status: "OK", asOf: "2026-12-16T00:00:00Z" };
      },
      p5Adapter: { evaluate },
      logger,
    });

    expect(summary).toEqual({ success: 2, failed: 2, skipped: 1, degradedSkip: 1 });
    // Chỉ narrative 3, 4, 5, 6 có P4 status OK mới gọi adapter.
    expect(evaluate.mock.calls.map((call) => call[0])).toEqual([3, 4, 5, 6]);
    expect(log).toHaveBeenCalledWith(
      "[P5] Skipping narrative 2: P4 status=DEGRADED (asOf 2026-12-16T00:00:00Z)"
    );
    expect(log).toHaveBeenCalledWith(
      "[P5] Post-refresh pipeline: success=2 failed=2 skipped=1 degradedSkip=1"
    );
    expect(error).toHaveBeenCalledWith(
      "[P5] Decision pipeline failed for narrative 4: persist — bad write"
    );
    expect(error).toHaveBeenCalledWith(
      "[P5] Unexpected error for narrative 5:",
      expect.any(Error)
    );
  });
});
