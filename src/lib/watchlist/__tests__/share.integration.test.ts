import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { db } from "@/db";
import { hashShareToken } from "../share";
import {
  createWatchlistShare,
  resolveWatchlistShare,
  revokeWatchlistShare,
} from "../share";

let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  const migration = readFileSync(
    join(process.cwd(), "drizzle/migrations/0046_product_events_and_watchlist_shares.sql"),
    "utf8"
  );
  await client.exec(migration);
  mockDbInstance = drizzle(client, { schema });
});

afterAll(async () => {
  await client.close();
});

describe("watchlist share (integration)", () => {
  beforeEach(async () => {
    await db.delete(schema.watchlistShares);
  });
  afterEach(async () => {
    await db.delete(schema.watchlistShares);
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
    await db.insert(schema.watchlistShares).values({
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
