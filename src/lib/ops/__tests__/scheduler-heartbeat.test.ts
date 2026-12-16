import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/db", () => {
  const state = {
    rows: [] as Array<{ value?: unknown }>,
    inserted: [] as Array<Record<string, unknown>>,
  };
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.from = () => chain;
  chain.where = () => chain;
  chain.limit = async () => state.rows;
  chain.insert = () => chain;
  chain.values = (value: Record<string, unknown>) => {
    state.inserted.push(value);
    return chain;
  };
  chain.onConflictDoUpdate = async () => undefined;
  return { __state: state, db: chain };
});
jest.mock("@/lib/services/alert-delivery.service", () => ({
  dispatchCustomText: jest.fn(async () => 1),
}));

const dbMock = require("@/db") as {
  __state: {
    rows: Array<{ value?: unknown }>;
    inserted: Array<Record<string, unknown>>;
  };
};
const { dispatchCustomText } = require("@/lib/services/alert-delivery.service") as {
  dispatchCustomText: jest.Mock<(...args: unknown[]) => Promise<number>>;
};

import { dispatchSchedulerStallAlert } from "../scheduler-heartbeat";
import type { SchedulerHeartbeatStatus } from "../heartbeat";

const NOW = Date.parse("2026-12-16T12:00:00Z");

function status(overrides: Partial<SchedulerHeartbeatStatus> = {}): SchedulerHeartbeatStatus {
  return {
    stalled: true,
    stallHours: 26,
    prolongedStalled: false,
    prolongedStallHours: 52,
    lastSuccessAt: new Date(NOW - 30 * 3_600_000).toISOString(),
    hoursSince: 30,
    jobName: "interval_refresh",
    ...overrides,
  };
}

describe("dispatchSchedulerStallAlert — cảnh báo thường và kéo dài", () => {
  const envKeys = ["NODE_ENV"] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, { NODE_ENV: "production" });
    dbMock.__state.rows = [];
    dbMock.__state.inserted = [];
    dispatchCustomText.mockClear();
    dispatchCustomText.mockResolvedValue(1);
  });

  afterEach(() => {
    const env = process.env as Record<string, string | undefined>;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete env[key];
      else env[key] = savedEnv[key];
    }
  });

  it("stalled thường dùng key và nội dung thường", async () => {
    const delivered = await dispatchSchedulerStallAlert(status(), NOW);

    expect(delivered).toBe(1);
    expect(dispatchCustomText).toHaveBeenCalledTimes(1);
    const [label, text] = dispatchCustomText.mock.calls[0] as [string, string];
    expect(label).toBe("Scheduler heartbeat stale");
    expect(text).not.toContain("KÉO DÀI");
    expect(dbMock.__state.inserted[0]).toMatchObject({ key: "ops.scheduler.stall.alert" });
  });

  it("stalled kéo dài dùng key riêng, cooldown riêng và nội dung escalation", async () => {
    const delivered = await dispatchSchedulerStallAlert(
      status({
        prolongedStalled: true,
        hoursSince: 72,
        lastSuccessAt: new Date(NOW - 72 * 3_600_000).toISOString(),
      }),
      NOW
    );

    expect(delivered).toBe(1);
    expect(dispatchCustomText).toHaveBeenCalledTimes(1);
    const [label, text] = dispatchCustomText.mock.calls[0] as [string, string];
    expect(label).toBe("Scheduler prolonged stall");
    expect(text).toContain("KÉO DÀI");
    expect(text).toContain("Ngưỡng stalled kéo dài: 52 giờ");
    expect(dbMock.__state.inserted[0]).toMatchObject({
      key: "ops.scheduler.stall.prolonged.alert",
    });
  });

  it("đang trong cooldown thì không gửi lặp", async () => {
    dbMock.__state.rows = [{ value: { sentAt: new Date(NOW - 3_600_000).toISOString() } }];
    const delivered = await dispatchSchedulerStallAlert(status(), NOW);

    expect(delivered).toBe(0);
    expect(dispatchCustomText).not.toHaveBeenCalled();
  });
});
