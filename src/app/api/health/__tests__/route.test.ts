import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/db", () => ({
  db: { execute: jest.fn(async () => ({ rows: [{ ok: 1 }] })) },
}));
jest.mock("@/lib/ops/scheduler-heartbeat", () => ({
  readSchedulerHeartbeatStatus: jest.fn(async () => ({
    stalled: false,
    stallHours: 7,
    prolongedStalled: false,
    prolongedStallHours: 48,
    lastSuccessAt: "2026-12-16T02:24:06.020Z",
    hoursSince: 1,
    jobName: "interval_refresh",
  })),
  dispatchSchedulerStallAlert: jest.fn(async () => 0),
}));
jest.mock("@/lib/market/alert-outbox", () => ({
  readRadarAlertOutboxStatus: jest.fn(async () => ({
    checked: true,
    pending: 0,
    failed: 0,
    sentToday: 0,
    suppressedToday: 0,
    oldestPendingAt: null,
    lastSentAt: null,
    lastError: null,
  })),
}));
jest.mock("@/lib/market/alert-stats", () => ({
  readRadarAlertStats: jest.fn(async () => null),
}));

import { GET } from "../route";

type Body = {
  ok: boolean;
  radarTelegramTargets: {
    env: string;
    configured: boolean;
    status: string;
    validTargets: number;
    invalidEntries: number;
    warning: string | null;
  };
};

describe("GET /api/health — trạng thái RADAR_TELEGRAM_TARGETS", () => {
  const original = process.env.RADAR_TELEGRAM_TARGETS;

  beforeEach(() => {
    delete process.env.RADAR_TELEGRAM_TARGETS;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.RADAR_TELEGRAM_TARGETS;
    else process.env.RADAR_TELEGRAM_TARGETS = original;
  });

  it("env hợp lệ → status valid, đếm đúng số target", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = JSON.stringify([
      { chatId: "-1006038857248", label: "public" },
    ]);
    const response = await GET();
    const body = (await response.json()) as Body;

    expect(response.status).toBe(200);
    expect(body.radarTelegramTargets).toEqual({
      env: "RADAR_TELEGRAM_TARGETS",
      configured: true,
      status: "valid",
      validTargets: 1,
      invalidEntries: 0,
      warning: null,
    });
  });

  it("env có giá trị nhưng không có target hợp lệ → status invalid, có cảnh báo", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = JSON.stringify([{ chatId: "-100...", label: "bad" }]);
    const response = await GET();
    const body = (await response.json()) as Body;

    expect(body.radarTelegramTargets).toMatchObject({
      env: "RADAR_TELEGRAM_TARGETS",
      configured: true,
      status: "invalid",
      validTargets: 0,
      invalidEntries: 1,
    });
    expect(body.radarTelegramTargets.warning).toContain("không có chatId hợp lệ");
  });

  it("trộn target đúng và sai → status partial, có cảnh báo", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = JSON.stringify([
      { chatId: "-1006038857248", label: "public" },
      { chatId: "-100...", label: "bad" },
    ]);
    const response = await GET();
    const body = (await response.json()) as Body;

    expect(body.radarTelegramTargets).toMatchObject({
      env: "RADAR_TELEGRAM_TARGETS",
      configured: true,
      status: "partial",
      validTargets: 1,
      invalidEntries: 1,
    });
    expect(body.radarTelegramTargets.warning).toContain("cả target hợp lệ và target không hợp lệ");
  });

  it("không đặt env → status unset", async () => {
    const response = await GET();
    const body = (await response.json()) as Body;

    expect(body.radarTelegramTargets).toEqual({
      env: "RADAR_TELEGRAM_TARGETS",
      configured: false,
      status: "unset",
      validTargets: 0,
      invalidEntries: 0,
      warning: null,
    });
  });
});
