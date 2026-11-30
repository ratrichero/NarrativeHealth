import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("next/headers", () => ({ cookies: jest.fn() }));
jest.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "nhd_session",
  verifySession: jest.fn(),
}));

import { cookies } from "next/headers";
import { verifySession } from "@/lib/auth/session";
import { isAdminRequest, unauthorizedResponse } from "../admin-guard";

const mockedCookies = cookies as jest.MockedFunction<typeof cookies>;
const mockedVerify = verifySession as jest.MockedFunction<typeof verifySession>;

function cookieStore(value: string | undefined) {
  return { get: () => (value ? { value } : undefined) } as never;
}

beforeEach(() => {
  mockedVerify.mockReset();
});

describe("isAdminRequest", () => {
  it("accepts an admin session", async () => {
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "admin", username: "cuongtv" });
    await expect(isAdminRequest()).resolves.toBe(true);
    expect(mockedVerify).toHaveBeenCalledWith("token");
  });

  it("rejects a regular user session", async () => {
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "user", username: "alice" });
    await expect(isAdminRequest()).resolves.toBe(false);
  });

  it("rejects missing or unverifiable sessions", async () => {
    mockedCookies.mockResolvedValue(cookieStore(undefined));
    mockedVerify.mockResolvedValueOnce(null);
    await expect(isAdminRequest()).resolves.toBe(false);

    mockedCookies.mockResolvedValue(cookieStore("expired"));
    mockedVerify.mockRejectedValueOnce(new Error("bad secret"));
    await expect(isAdminRequest()).resolves.toBe(false);
  });
});

describe("unauthorizedResponse", () => {
  it("is 401, no-store and does not leak data", async () => {
    const response = unauthorizedResponse();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ success: false, error: "Unauthorized" });
  });
});
