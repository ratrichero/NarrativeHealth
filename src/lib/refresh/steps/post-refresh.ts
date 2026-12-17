/**
 * Refresh step 3 — post-refresh P3/P5 execution.
 *
 * Both steps are additive and non-blocking: a failure is logged and never
 * changes the refresh result. Isolated here so each can be tested without the
 * full 900-line route handler.
 */

export interface P3LoopResultLike {
  executed: number;
  skipped: number;
  notEligible: number;
  failed: number;
  window: string;
  outcomes: Array<{ action: string; narrativeId: number; error?: string }>;
}

export interface RunP3PostRefreshOptions {
  runP3ExecutionLoop: () => Promise<P3LoopResultLike>;
  logger?: Pick<Console, "log" | "warn" | "error">;
  /** Override cho test; mặc định gọi OPS-HEALTH alertP3Failure. */
  alertP3Failure?: (result: P3LoopResultLike) => Promise<unknown>;
}

export async function runP3PostRefreshStep(options: RunP3PostRefreshOptions): Promise<void> {
  const logger = options.logger ?? console;
  try {
    const p3Result = await options.runP3ExecutionLoop();
    logger.log(
      `[P3] Post-refresh execution loop: executed=${p3Result.executed} skipped=${p3Result.skipped} notEligible=${p3Result.notEligible} failed=${p3Result.failed} window=${p3Result.window}`
    );
    if (p3Result.failed > 0) {
      const reasons = p3Result.outcomes
        .filter((outcome) => outcome.action === "failed")
        .map((outcome) => `narrative ${outcome.narrativeId}: ${outcome.error ?? "unknown"}`)
        .join(" | ");
      logger.warn(`[P3] Post-refresh failed reasons: ${reasons}`);
      // OPS-HEALTH: cùng cảnh báo như đường scheduler (/api/scheduler/p3/execute).
      try {
        if (options.alertP3Failure) {
          await options.alertP3Failure(p3Result);
        } else {
          const { alertP3Failure } = await import("@/lib/ops/data-health");
          await alertP3Failure(p3Result);
        }
      } catch (alertError) {
        logger.warn(
          "[OPS-HEALTH] Không gửi được cảnh báo P3 fail (post-refresh):",
          alertError instanceof Error ? alertError.message : String(alertError)
        );
      }
    }
  } catch (error) {
    // P3 execution failure must never break refresh.
    logger.error("[P3] Post-refresh execution loop failed (non-blocking):", error);
  }
}

export interface P4SnapshotLike {
  status: string;
  asOf?: unknown;
}

export interface P5AdapterLike {
  evaluate(
    narrativeId: number,
    snapshot: P4SnapshotLike
  ): Promise<{ error?: { stage: string; message: string } | null }>;
}

export interface RunP5PostRefreshOptions {
  activeNarratives: Array<{ id: number }>;
  getP4DecisionSupport: (narrativeId: number) => Promise<P4SnapshotLike | null>;
  p5Adapter: P5AdapterLike;
  logger?: Pick<Console, "log" | "warn" | "error">;
}

export interface P5PostRefreshSummary {
  success: number;
  failed: number;
  skipped: number;
  degradedSkip: number;
}

export async function runP5PostRefreshStep(
  options: RunP5PostRefreshOptions
): Promise<P5PostRefreshSummary> {
  const logger = options.logger ?? console;
  let success = 0;
  let failed = 0;
  let skipped = 0;
  let degradedSkip = 0;

  for (const narrative of options.activeNarratives) {
    try {
      const p4Snapshot = await options.getP4DecisionSupport(narrative.id);
      if (!p4Snapshot) {
        skipped += 1;
        continue;
      }
      if (p4Snapshot.status !== "OK") {
        degradedSkip += 1;
        logger.log(
          `[P5] Skipping narrative ${narrative.id}: P4 status=${p4Snapshot.status} (asOf ${String(p4Snapshot.asOf)})`
        );
        continue;
      }

      const result = await options.p5Adapter.evaluate(narrative.id, p4Snapshot);
      if (result.error) {
        failed += 1;
        logger.error(
          `[P5] Decision pipeline failed for narrative ${narrative.id}: ${result.error.stage} — ${result.error.message}`
        );
      } else {
        success += 1;
      }
    } catch (error) {
      failed += 1;
      logger.error(`[P5] Unexpected error for narrative ${narrative.id}:`, error);
    }
  }

  logger.log(
    `[P5] Post-refresh pipeline: success=${success} failed=${failed} skipped=${skipped} degradedSkip=${degradedSkip}`
  );
  return { success, failed, skipped, degradedSkip };
}
