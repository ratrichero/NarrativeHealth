import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { db } from "@/db";
import { watchlistShares } from "@/db/schema";
import { hashShareToken } from "../share";
import {
  createWatchlistShare,
  resolveWatchlistShare,
  revokeWatchlistShare,
} from "../share";

describe("watchlist share (integration)", () => {
  beforeEach(async () => {
    await db.delete(watchlistShares);
  });
  afterEach(async () => {
    await db.delete(watchlistShares);
  });

  it("creates, resolves and revokes a share link", async () => {
    const share = await createWatchlistShare("tester");
    expect(share.id).toBeGreaterThan(0);
    expect(share.token).toHaveLength(32);

    const resolved = await resolveWatchlistShare(share.token);
    expect(resolved?.id).toBe(share.id);

    expect(await revokeWatchlistShare(share.id)).toBe(true);
    await expect(resolveWatchlistShare(share.token)).resolves.toBeNull();
    // Thu hồi lần hai không còn gì để thu hồi.
    expect(await revokeWatchlistShare(share.id)).toBe(false);
  });

  it("does not resolve an expired share", async () => {
    const token = "expired-token-1234567890123456";
    await db.insert(watchlistShares).values({
      tokenHash: hashShareToken(token),
      createdBy: null,
      expiresAt: new Date(Date.now() - 60_000),
    });
    await expect(resolveWatchlistShare(token)).resolves.toBeNull();
  });

  it("does not resolve a revoked share", async () => {
    const share = await createWatchlistShare(null);
    await revokeWatchlistShare(share.id);
    await expect(resolveWatchlistShare(share.token)).resolves.toBeNull();
  });
});
