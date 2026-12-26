import { NextRequest } from "next/server";

jest.mock("@/lib/market/accuracy-consistency-read", () => ({
  readAccuracyConsistency: jest.fn(),
}));

// Middleware AUTH-01 thật được gọi bên dưới; chỉ thay lớp xác thực phiên.
jest.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "nh_session",
  verifySession: jest.fn(async () => null),
}));
jest.mock("@/lib/http/same-origin", () => ({
  isCrossSiteMutation: jest.fn(() => false),
  parseTrustedOrigins: jest.fn(() => []),
}));
jest.mock("@/lib/obs/event-log", () => ({ logEvent: jest.fn() }));

import { GET } from "../route";
import { middleware, config as middlewareConfig } from "@/middleware";
import { readAccuracyConsistency } from "@/lib/market/accuracy-consistency-read";
import { isSchedulerTokenRoute } from "@/lib/env/scheduler-routes";

const readMock = readAccuracyConsistency as jest.MockedFunction<typeof readAccuracyConsistency>;
const ENDPOINT = "/api/admin/radar/accuracy-consistency";

const fakePayload = {
  version: "accuracy-consistency-v1",
  basis: "full",
  capped: false,
  truncated: false,
  warning: null,
};

describe("GET /api/admin/radar/accuracy-consistency", () => {
  beforeEach(() => {
    readMock.mockReset();
    readMock.mockResolvedValue(fakePayload as never);
  });

  it("trả 200 theo envelope success/data và truyền days xuống lớp đọc", async () => {
    const res = await GET(new Request(`http://localhost${ENDPOINT}?days=90`));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ success: true, data: fakePayload });
    expect(readMock).toHaveBeenCalledWith({ days: "90" });
  });

  it("DB lỗi → 500, envelope success=false, không lộ chi tiết lỗi", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    readMock.mockRejectedValueOnce(new Error("db down"));

    const res = await GET(new Request(`http://localhost${ENDPOINT}`));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json).toEqual({
      success: false,
      error: "Không đọc được accuracy consistency.",
    });
    expect(JSON.stringify(json)).not.toContain("db down");
    warn.mockRestore();
  });

  it("middleware AUTH-01 chặn request không có admin session bằng 401 JSON", async () => {
    const res = await middleware(
      new NextRequest(`http://localhost${ENDPOINT}?days=30`, { method: "GET" })
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      success: false,
      error: "Unauthorized — admin session required.",
    });
  });

  it("middleware matcher bao phủ endpoint mới", () => {
    const matcher = middlewareConfig.matcher[0];
    const pattern = new RegExp(`^${matcher}$`);
    expect(pattern.test(ENDPOINT)).toBe(true);
  });

  it("endpoint không nằm trong danh sách miễn trừ scheduler và nằm dưới /api/admin", () => {
    expect(ENDPOINT.startsWith("/api/admin/")).toBe(true);
    expect(isSchedulerTokenRoute(ENDPOINT)).toBe(false);
  });
});
