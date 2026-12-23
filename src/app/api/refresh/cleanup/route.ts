import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { schedulerLogs } from "@/db/schema";
import { and, lt, eq, sql } from "drizzle-orm";
import { runtimeGuardResponse } from "@/lib/env/route-guard";
import { authorizeSchedulerRequest, schedulerUnauthorized } from "@/lib/env/scheduler-token";

export const dynamic = "force-dynamic";

// Stale job timeout. Refresh full có khoá 30 phút và chạy thực tế tới ~17 phút,
// nên cleanup định kỳ phải chờ lâu hơn khoá để không đánh dấu FAILED một lượt
// refresh đang chạy bình thường.
const STALE_TIMEOUT = 35 * 60 * 1000;

/**
 * Dọn dữ liệu cũ để DB không phình: phiên chat quá 30 ngày (message cascade),
 * quota chat cũ, link watchlist đã hết hạn, fingerprint Square hết hạn, và
 * rate_limits cũ. Chạy chung trong endpoint cleanup của scheduler. Lỗi từng
 * bảng không chặn các bảng khác. Trả số dòng đã xoá theo tên bảng.
 */
async function pruneOldRows(): Promise<Record<string, number>> {
  const jobs: Array<{ name: string; query: ReturnType<typeof sql> }> = [
    {
      name: "chat_sessions",
      query: sql`WITH d AS (DELETE FROM chat_sessions WHERE updated_at < now() - interval '30 days' RETURNING 1) SELECT count(*)::int AS n FROM d`,
    },
    {
      name: "chat_quota_usage",
      query: sql`WITH d AS (DELETE FROM chat_quota_usage WHERE day < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 30 RETURNING 1) SELECT count(*)::int AS n FROM d`,
    },
    {
      name: "watchlist_shares",
      query: sql`WITH d AS (DELETE FROM watchlist_shares WHERE expires_at < now() - interval '7 days' RETURNING 1) SELECT count(*)::int AS n FROM d`,
    },
    {
      name: "square_fingerprints",
      query: sql`WITH d AS (DELETE FROM square_fingerprints WHERE expires_at IS NOT NULL AND expires_at < now() RETURNING 1) SELECT count(*)::int AS n FROM d`,
    },
    {
      name: "rate_limits",
      query: sql`WITH d AS (DELETE FROM rate_limits WHERE window_start < now() - interval '1 day' RETURNING 1) SELECT count(*)::int AS n FROM d`,
    },
  ];
  const pruned: Record<string, number> = {};
  for (const job of jobs) {
    try {
      const result = (await db.execute(job.query)) as unknown as {
        rows?: Array<{ n?: number | string }>;
      };
      pruned[job.name] = Number(result.rows?.[0]?.n ?? 0);
    } catch (error) {
      pruned[job.name] = 0;
      console.warn(
        `[REFRESH-CLEANUP] bỏ qua dọn ${job.name}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  return pruned;
}

// POST - Clean up stale STARTED jobs
export async function POST(request: NextRequest) {
  // ENV-GUARD-01: sửa scheduler_logs production — local mặc định read-only.
  const blocked = runtimeGuardResponse(request, "write");
  if (blocked) return blocked;

  // SCHEDULER-AUTH: guard chỉ kiểm Host (header do client gửi). Cleanup sửa
  // scheduler_logs production nên phải có đúng một trong: token scheduler
  // (SCHEDULER_REFRESH_TOKEN), admin session, hoặc APP_ENV=development.
  const auth = await authorizeSchedulerRequest(request);
  if (!auth.ok) {
    console.warn("[REFRESH-CLEANUP] POST rejected: missing/invalid scheduler credentials");
    return schedulerUnauthorized(auth);
  }

  try {
    const now = new Date();
    const staleTime = new Date(now.getTime() - STALE_TIMEOUT);

    // Find all STARTED jobs that started before the stale threshold. Lọc
    // status trong SQL để 100 dòng cũ COMPLETED không che mất job STARTED kẹt.
    const staleStartedJobs = await db
      .select()
      .from(schedulerLogs)
      .where(and(eq(schedulerLogs.status, "STARTED"), lt(schedulerLogs.startedAt, staleTime)))
      .limit(100);

    let cleanedCount = 0;

    for (const job of staleStartedJobs) {
      await db
        .update(schedulerLogs)
        .set({
          status: "FAILED",
          completedAt: new Date(),
          duration: Math.round((now.getTime() - job.startedAt.getTime()) / 1000),
          errorMessage: "Job timeout - marked as stale by cleanup",
        })
        .where(eq(schedulerLogs.id, job.id));
      cleanedCount++;
    }

    const pruned = await pruneOldRows();

    return NextResponse.json({
      success: true,
      data: {
        message: `Cleaned up ${cleanedCount} stale job(s)`,
        cleanedCount,
        staleJobs: staleStartedJobs.map((job) => ({
          id: job.id,
          jobName: job.jobName,
          startedAt: job.startedAt.toISOString(),
        })),
        pruned,
      },
    });
  } catch (error) {
    console.error("Error cleaning up stale jobs:", error);
    return NextResponse.json(
      { success: false, error: "Failed to clean up stale jobs" },
      { status: 500 }
    );
  }
}