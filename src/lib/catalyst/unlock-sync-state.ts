// ALERT-06-SYNC — lưu kết quả lần đồng bộ unlock gần nhất (collector → event_risks).
//
// Cảnh báo STALE của `unlocks.event_risks` cần biết lần đồng bộ unlock có lỗi
// không. Bảng event_risks rỗng/không có lịch trong cửa sổ có thể là bình
// thường (token không có unlock), nên không dùng số dòng để đoán lỗi.

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";

const KEY = "unlock.sync";

export interface UnlockSyncState {
  startedAt: string;
  finishedAt: string;
  configured: boolean;
  fetched: number;
  matched: number;
  upserted: number;
  errors: string[];
  /** True khi không lấy được dữ liệu từ provider nào hoặc mọi bản ghi khớp đều ghi lỗi. */
  failed: boolean;
}

export function normalizeUnlockSyncState(value: unknown): UnlockSyncState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const int = (input: unknown) => (Number.isFinite(Number(input)) ? Number(input) : 0);
  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((item): item is string => typeof item === "string")
    : [];
  return {
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
    finishedAt: typeof raw.finishedAt === "string" ? raw.finishedAt : "",
    configured: raw.configured === true,
    fetched: int(raw.fetched),
    matched: int(raw.matched),
    upserted: int(raw.upserted),
    errors,
    // Bản ghi cũ chưa có `failed` thì suy từ errors.
    failed: typeof raw.failed === "boolean" ? raw.failed : errors.length > 0,
  };
}

export async function readUnlockSyncState(): Promise<UnlockSyncState | null> {
  try {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY)).limit(1);
    return normalizeUnlockSyncState(row?.value);
  } catch {
    return null;
  }
}

export async function recordUnlockSyncState(state: UnlockSyncState): Promise<void> {
  try {
    await db
      .insert(appSettings)
      .values({ key: KEY, value: state, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: state, updatedAt: new Date() },
      });
  } catch (error) {
    console.warn(
      "[UNLOCK-SYNC] không lưu được trạng thái đồng bộ:",
      error instanceof Error ? error.message : String(error)
    );
  }
}
