import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSelect = jest.fn();

jest.mock("next/headers", () => ({ cookies: jest.fn() }));
jest.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "nhd_session",
  verifySession: jest.fn(),
}));
jest.mock("@/db", () => ({
  db: { select: (...args: unknown[]) => mockSelect(...args) },
}));

import { cookies } from "next/headers";
import { verifySession } from "@/lib/auth/session";
import { isAdminRequest, unauthorizedResponse } from "../admin-guard";

const mockedCookies = cookies as jest.MockedFunction<typeof cookies>;
const mockedVerify = verifySession as jest.MockedFunction<typeof verifySession>;

function cookieStore(value: string | undefined) {
  return { get: () => (value ? { value } : undefined) } as never;
}

/** Chain tối thiểu cho `select().from().where().limit()`. */
function adminQuery(rows: unknown[]) {
  const builder = {
    from: () => builder,
    where: () => builder,
    limit: async () => rows,
  };
  return builder;
}

beforeEach(() => {
  mockedVerify.mockReset();
  mockSelect.mockReset();
  mockSelect.mockReturnValue(adminQuery([{ id: 1 }]) as never);
});

describe("isAdminRequest", () => {
  it("accepts an active admin session", async () => {
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "admin", username: "cuongtv" });
    await expect(isAdminRequest()).resolves.toBe(true);
    expect(mockedVerify).toHaveBeenCalledWith("token");
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("rejects an admin whose account is disabled", async () => {
    mockSelect.mockReturnValueOnce(adminQuery([]) as never);
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "admin", username: "cuongtv" });
    await expect(isAdminRequest()).resolves.toBe(false);
  });

  it("rejects a regular user session without touching admin lookup", async () => {
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "user", username: "alice" });
    await expect(isAdminRequest()).resolves.toBe(false);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("rejects missing or unverifiable sessions", async () => {
    mockedCookies.mockResolvedValue(cookieStore(undefined));
    mockedVerify.mockResolvedValueOnce(null);
    await expect(isAdminRequest()).resolves.toBe(false);

    mockedCookies.mockResolvedValue(cookieStore("expired"));
    mockedVerify.mockRejectedValueOnce(new Error("bad secret"));
    await expect(isAdminRequest()).resolves.toBe(false);
  });

  it("fails closed when the admin lookup throws", async () => {
    mockSelect.mockImplementationOnce(() => {
      throw new Error("db down");
    });
    mockedCookies.mockResolvedValue(cookieStore("token"));
    mockedVerify.mockResolvedValueOnce({ sub: "admin", username: "cuongtv" });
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
