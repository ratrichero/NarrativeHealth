/**
 * AUDIT — ghi `admin_audit_log` cho mọi admin mutation, kèm `request_id` và một
 * dòng structured log cùng id đó.
 *
 * Nhờ vậy một thao tác trên dashboard truy được xuyên suốt:
 *
 *   log edge (admin.mutation.received, requestId=X)
 *     → dòng log route (admin.audit, requestId=X)
 *     → admin_audit_log.request_id = X
 *
 * Node runtime (dùng `pg`), không import từ middleware.
 */

import type { NextRequest } from "next/server";
import { db } from "@/db";
import { adminAuditLog } from "@/db/schema";
import { actorFromRequest } from "@/lib/auth/guard";
import { logEvent } from "@/lib/obs/event-log";
import { requestIdFromHeaders } from "@/lib/obs/request-id";

export type AdminAuditEntry = {
  action: string;
  entityType: string;
  entityId?: number | null;
  detail?: Record<string, unknown> | null;
  /** Mặc định lấy từ session; chỉ truyền khi caller đã có actor. */
  actor?: string;
};

/**
 * Ghi một dòng audit rồi emit structured log cùng `requestId`.
 */
export async function recordAdminAudit(
  request: NextRequest,
  entry: AdminAuditEntry
): Promise<void> {
  const requestId = requestIdFromHeaders(request.headers);
  const actor = entry.actor ?? (await actorFromRequest(request));

  await db.insert(adminAuditLog).values({
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    actor,
    requestId,
    detail: entry.detail ?? null,
  });

  logEvent("info", "admin.audit", {
    requestId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    actor,
    method: request.method,
    path: request.nextUrl?.pathname ?? null,
  });
}
