import { describe, expect, it } from "@jest/globals";
import {
  buildWatchdogAlertMessage,
  decideWatchdogAction,
  parseCooldownMinutes,
  type ServiceCheck,
} from "../watchdog";

const okChecks: ServiceCheck[] = [
  { name: "nextjs-dashboard", ok: true },
  { name: "fastapi-backend", ok: true },
];
const downChecks: ServiceCheck[] = [
  { name: "nextjs-dashboard", ok: false, detail: "HTTP 500" },
  { name: "fastapi-backend", ok: true },
];

describe("decideWatchdogAction", () => {
  const now = Date.parse("2026-12-18T10:00:00.000Z");
  const cooldown = 30 * 60_000;

  it("bình thường thì không làm gì", () => {
    expect(decideWatchdogAction(okChecks, { down: false, lastAlertAt: null }, now, cooldown)).toBe("none");
  });

  it("lỗi lần đầu thì cảnh báo", () => {
    expect(decideWatchdogAction(downChecks, { down: false, lastAlertAt: null }, now, cooldown)).toBe("alert");
  });

  it("vẫn lỗi trong cooldown thì không spam", () => {
    expect(
      decideWatchdogAction(
        downChecks,
        { down: true, lastAlertAt: new Date(now - 10 * 60_000).toISOString() },
        now,
        cooldown
      )
    ).toBe("none");
  });

  it("lỗi kéo dài quá cooldown thì cảnh báo lại", () => {
    expect(
      decideWatchdogAction(
        downChecks,
        { down: true, lastAlertAt: new Date(now - 31 * 60_000).toISOString() },
        now,
        cooldown
      )
    ).toBe("alert");
  });

  it("hồi phục sau khi đã cảnh báo thì gửi tin hồi phục", () => {
    expect(
      decideWatchdogAction(
        okChecks,
        { down: true, lastAlertAt: new Date(now - 60 * 60_000).toISOString() },
        now,
        cooldown
      )
    ).toBe("recover");
  });
});

describe("buildWatchdogAlertMessage", () => {
  it("liệt kê dịch vụ lỗi", () => {
    const msg = buildWatchdogAlertMessage(downChecks, new Date("2026-12-18T10:00:00.000Z"));
    expect(msg).toContain("nextjs-dashboard: HTTP 500");
    expect(msg).not.toContain("fastapi-backend");
  });
});

describe("parseCooldownMinutes", () => {
  it("mặc định 30, kẹp trong 1..1440", () => {
    expect(parseCooldownMinutes(undefined)).toBe(30);
    expect(parseCooldownMinutes("")).toBe(30);
    expect(parseCooldownMinutes("abc")).toBe(30);
    expect(parseCooldownMinutes("0")).toBe(1);
    expect(parseCooldownMinutes("999999")).toBe(1440);
    expect(parseCooldownMinutes("15")).toBe(15);
  });
});
