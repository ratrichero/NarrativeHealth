import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { watchlistShares } from "@/db/schema";

export const WATCHLIST_SHARE_TTL_DAYS = 7;

/** Chỉ lưu hash SHA-256; token gốc trả về đúng một lần cho admin. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface CreatedWatchlistShare {
  id: number;
  token: string;
  expiresAt: string;
}

export async function createWatchlistShare(
  createdBy: string | null
): Promise<CreatedWatchlistShare> {
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + WATCHLIST_SHARE_TTL_DAYS * 86400_000);
  const [created] = await db
    .insert(watchlistShares)
    .values({
      tokenHash: hashShareToken(token),
      createdBy,
      expiresAt,
    })
    .returning({ id: watchlistShares.id });
  return { id: created.id, token, expiresAt: expiresAt.toISOString() };
}

/** Trả row còn hiệu lực; token sai/hết hạn/bị thu hồi đều là null. */
export async function resolveWatchlistShare(token: string) {
  if (!token || token.length < 20 || token.length > 128) return null;
  const [share] = await db
    .select()
    .from(watchlistShares)
    .where(
      and(
        eq(watchlistShares.tokenHash, hashShareToken(token)),
        isNull(watchlistShares.revokedAt),
        gt(watchlistShares.expiresAt, new Date())
      )
    )
    .limit(1);
  return share ?? null;
}

export async function revokeWatchlistShare(id: number): Promise<boolean> {
  const rows = await db
    .update(watchlistShares)
    .set({ revokedAt: new Date() })
    .where(and(eq(watchlistShares.id, id), isNull(watchlistShares.revokedAt)))
    .returning({ id: watchlistShares.id });
  return rows.length > 0;
}
