/**
 * LLM-CANARY-01 — start the tier probe loop once per server process.
 * OBS-CRASH — log unhandled rejections / uncaught exceptions as one JSON line
 * before exiting so pm2 restarts leave a trace instead of dying silently.
 *
 * Next.js runs instrumentation in every runtime; both use Node APIs, so they
 * are nodejs-only and skipped under test.
 */
function installProcessErrorLogging(): void {
  const write = (event: string, error: unknown, fatal: boolean) => {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        event,
        fatal,
        message: err.message.slice(0, 500),
        stack: (err.stack ?? "").split("\n").slice(0, 8).join("\n"),
      })
    );
  };

  process.on("unhandledRejection", (reason) => {
    write("process.unhandled_rejection", reason, true);
    process.exit(1);
  });
  process.on("uncaughtException", (error) => {
    write("process.uncaught_exception", error, true);
    process.exit(1);
  });
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "test") return;
  installProcessErrorLogging();
  const { startLlmCanary } = await import("./lib/llm/canary");
  startLlmCanary();
}
