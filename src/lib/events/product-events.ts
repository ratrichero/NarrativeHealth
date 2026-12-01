import { desc, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { productEvents } from "@/db/schema";

/**
 * Sự kiện tối giản cho các trigger của ADR-0001. Không chứa PII ngoài username
 * (vốn đã nằm trong bảng users); lỗi ghi log không được làm hỏng request chính.
 */
export const PRODUCT_EVENT_NAMES = [
  "user_login",
  "watchlist_gate_view",
  "watchlist_view",
  "watchlist_share_created",
] as const;

export type ProductEventName = (typeof PRODUCT_EVENT_NAMES)[number];

/** Tài khoản test/smoke không được tính vào trigger "người dùng thật". */
export function isTestAccount(username: string | null | undefined): boolean {
  if (!username) return false;
  return /(^|[_\-.])(test|smoke|probe|e2e)([_\-.]|$)/i.test(username);
}

export async function recordProductEvent(
  name: ProductEventName,
  metadata?: Record<string, unknown>
): Promise<void> {
  try {
    await db.insert(productEvents).values({ name, metadata: metadata ?? null });
  } catch (error) {
    console.warn("[product-event] failed to record", name, error);
  }
}

export interface ProductEventSummary {
  since: string;
  counts: Record<string, number>;
  realUserLogins: number;
  testUserLogins: number;
}

/** Tổng hợp cho admin: đếm theo tên + tách login thật/test trong N ngày. */
export async function summarizeProductEvents(days = 30): Promise<ProductEventSummary> {
  const sinceDate = new Date(Date.now() - days * 86400_000);
  const since = sinceDate.toISOString();

  const rows = await db
    .select({
      name: productEvents.name,
      count: sql<number>`count(*)::int`,
    })
    .from(productEvents)
    .where(gte(productEvents.createdAt, sinceDate))
    .groupBy(productEvents.name);

  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.name] = row.count;

  const [loginSplit] = await db
    .select({
      real: sql<number>`count(*) FILTER (WHERE (${productEvents.metadata}->>'isTest') = 'false')::int`,
      test: sql<number>`count(*) FILTER (WHERE (${productEvents.metadata}->>'isTest') = 'true')::int`,
    })
    .from(productEvents)
    .where(gte(productEvents.createdAt, sinceDate));

  return {
    since,
    counts,
    realUserLogins: loginSplit?.real ?? 0,
    testUserLogins: loginSplit?.test ?? 0,
  };
}

/** Dùng cho script/ops: các sự kiện gần nhất. */
export async function recentProductEvents(limit = 50) {
  return db
    .select()
    .from(productEvents)
    .orderBy(desc(productEvents.createdAt))
    .limit(limit);
}
