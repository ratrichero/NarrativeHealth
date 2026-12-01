import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@/db", () => ({ db: {} }));

import { hashShareToken, resolveWatchlistShare } from "../share";

describe("watchlist share tokens", () => {
  it("hashes deterministically and never stores the raw token shape", () => {
    const token = "abc123";
    expect(hashShareToken(token)).toBe(hashShareToken(token));
    expect(hashShareToken(token)).toHaveLength(64);
    expect(hashShareToken(token)).not.toBe(token);
  });

  it("rejects implausibly short/long tokens before querying the DB", async () => {
    await expect(resolveWatchlistShare("short")).resolves.toBeNull();
    await expect(resolveWatchlistShare("x".repeat(129))).resolves.toBeNull();
  });
});
