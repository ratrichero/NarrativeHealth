import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NextRequest } from "next/server";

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
jest.mock("@/lib/settings/radar-config", () => ({
  readRadarRuntimeConfig: jest.fn(async () => ({
    config: { telegramTargets: [] },
    applied: [],
    stored: {},
    updatedAt: null,
    updatedBy: null,
  })),
}));

import { readRadarRuntimeConfig } from "@/lib/settings/radar-config";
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
  radarConfig: {
    checked: boolean;
    source?: string;
    updatedAt?: string | null;
    overriddenFields?: string[];
    telegramTargets?: { source: string; count: number };
  };
};

const readConfigMock = readRadarRuntimeConfig as jest.MockedFunction<
  typeof readRadarRuntimeConfig
>;
const configSnapshot = (overrides: Record<string, unknown> = {}) =>
  ({
    config: { telegramTargets: [] },
    applied: [],
    stored: {},
    updatedAt: null,
    updatedBy: null,
    ...overrides,
  }) as unknown as Awaited<ReturnType<typeof readRadarRuntimeConfig>>;

const TOKEN = "health-test-token";

function authed(): Promise<Response> {
  return GET(
    new NextRequest("http://localhost/api/health", {
      headers: { "x-scheduler-token": TOKEN },
    })
  );
}

describe("GET /api/health — trạng thái RADAR_TELEGRAM_TARGETS", () => {
  const original = process.env.RADAR_TELEGRAM_TARGETS;
  const originalToken = process.env.SCHEDULER_REFRESH_TOKEN;

  beforeEach(() => {
    delete process.env.RADAR_TELEGRAM_TARGETS;
    process.env.SCHEDULER_REFRESH_TOKEN = TOKEN;
    readConfigMock.mockResolvedValue(configSnapshot());
  });

  afterEach(() => {
    if (original === undefined) delete process.env.RADAR_TELEGRAM_TARGETS;
    else process.env.RADAR_TELEGRAM_TARGETS = original;
    if (originalToken === undefined) delete process.env.SCHEDULER_REFRESH_TOKEN;
    else process.env.SCHEDULER_REFRESH_TOKEN = originalToken;
  });

  it("public không có token chỉ nhận { ok: true }, không lộ chi tiết", async () => {
    const response = await GET(new NextRequest("http://localhost/api/health"));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
  });

  it("env hợp lệ → status valid, đếm đúng số target", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = JSON.stringify([
      { chatId: "-1006038857248", label: "public" },
    ]);
    const response = await authed();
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
    const response = await authed();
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
    const response = await authed();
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
    const response = await authed();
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

  it("không có DB override → radarConfig source env", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = "-1006038857248";
    readConfigMock.mockResolvedValue(
      configSnapshot({
        config: { telegramTargets: [{ chatId: "-1006038857248" }] },
      })
    );
    const response = await authed();
    const body = (await response.json()) as Body;

    expect(body.radarConfig).toEqual({
      checked: true,
      source: "env",
      updatedAt: null,
      overriddenFields: [],
      telegramTargets: { source: "env", count: 1 },
    });
  });

  it("Admin ghim telegramTargets trong DB → radarConfig source db dù env unset", async () => {
    readConfigMock.mockResolvedValue(
      configSnapshot({
        config: { telegramTargets: [{ chatId: "-1006038857248", label: "db" }] },
        applied: ["telegramTargets"],
        updatedAt: "2026-12-16T06:00:00.000Z",
      })
    );
    const response = await authed();
    const body = (await response.json()) as Body;

    expect(body.radarTelegramTargets.status).toBe("unset");
    expect(body.radarConfig).toEqual({
      checked: true,
      source: "db",
      updatedAt: "2026-12-16T06:00:00.000Z",
      overriddenFields: ["telegramTargets"],
      telegramTargets: { source: "db", count: 1 },
    });
  });

  it("DB ghi đè telegramTargets bằng mảng rỗng → source db, count 0 dù env có target", async () => {
    process.env.RADAR_TELEGRAM_TARGETS = "-1006038857248";
    readConfigMock.mockResolvedValue(
      configSnapshot({ applied: ["telegramTargets"], updatedAt: "2026-12-16T06:00:00.000Z" })
    );
    const response = await authed();
    const body = (await response.json()) as Body;

    expect(body.radarTelegramTargets.status).toBe("valid");
    expect(body.radarConfig.telegramTargets).toEqual({ source: "db", count: 0 });
  });

  it("không đọc được runtime config → checked false, health vẫn 200", async () => {
    readConfigMock.mockRejectedValue(new Error("db down"));
    const response = await authed();
    const body = (await response.json()) as Body;

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.radarConfig).toEqual({ checked: false });
  });
});
