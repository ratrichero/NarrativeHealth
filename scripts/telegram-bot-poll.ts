/**
 * TELEGRAM-ADMIN-BOT — poll getUpdates cho bot DM (không cần HTTPS công khai).
 *
 * VPS hiện chỉ mở cổng 3000 (không reverse proxy/TLS), nên Telegram không gọi
 * được webhook `https://<domain>/api/telegram/webhook` (Connection timed out).
 * Script này lấy update bằng long polling và gọi cùng `handleTelegramUpdate`
 * như webhook, nên mọi logic allowlist/lệnh/LLM giữ nguyên.
 *
 * Chạy bởi cron mỗi phút với `flock -n`: lượt đầu giữ khoá và chạy vòng lặp
 * long polling liên tục (gần realtime); các lượt cron sau tự thoát vì khoá
 * đang bận. Nếu tiến trình chết, lượt cron kế tiếp khởi động lại nó.
 *
 * Usage:
 *   set -a && . ./.env && set +a && npx tsx scripts/telegram-bot-poll.ts
 *   npx tsx scripts/telegram-bot-poll.ts --once   # lấy 1 lượt rồi thoát (test)
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { handleTelegramUpdate, createChatRateLimiter } from "../src/lib/radar/bot";

const ONCE = process.argv.includes("--once");
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
const OFFSET_PATH = resolve(process.cwd(), ".deploy-state/telegram-bot-offset.json");
const limiter = createChatRateLimiter();

function log(line: string): void {
  console.info(`[TELEGRAM-POLL] ${new Date().toISOString()} ${line}`);
}

function readOffset(): number {
  try {
    const raw = JSON.parse(readFileSync(OFFSET_PATH, "utf8")) as { offset?: unknown };
    return typeof raw.offset === "number" && Number.isFinite(raw.offset) && raw.offset >= 0
      ? Math.floor(raw.offset)
      : 0;
  } catch {
    return 0;
  }
}

function saveOffset(offset: number): void {
  try {
    mkdirSync(dirname(OFFSET_PATH), { recursive: true });
    writeFileSync(OFFSET_PATH, JSON.stringify({ offset }));
  } catch (error) {
    console.error(
      "[TELEGRAM-POLL] không lưu được offset:",
      error instanceof Error ? error.message : error
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function getUpdates(offset: number): Promise<unknown[]> {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      offset,
      timeout: ONCE ? 0 : 25,
      allowed_updates: ["message"],
    }),
    signal: AbortSignal.timeout(ONCE ? 15_000 : 40_000),
  });
  if (!res.ok) throw new Error(`getUpdates HTTP ${res.status}`);
  const body = (await res.json()) as { ok?: boolean; result?: unknown[]; description?: string };
  if (!body.ok) throw new Error(`getUpdates not ok: ${body.description ?? "unknown"}`);
  return Array.isArray(body.result) ? body.result : [];
}

async function main(): Promise<void> {
  if (!TOKEN) {
    console.error("[TELEGRAM-POLL] TELEGRAM_BOT_TOKEN chưa set");
    process.exit(1);
  }
  let offset = readOffset();
  log(`started mode=${ONCE ? "once" : "follow"} offset=${offset}`);

  for (;;) {
    try {
      const updates = await getUpdates(offset);
      for (const raw of updates) {
        const id = (raw as { update_id?: unknown })?.update_id;
        try {
          const result = await handleTelegramUpdate(raw, undefined, limiter);
          if (result.handled) {
            log(
              `update=${String(id)} command=${result.command ?? "-"}${
                result.rateLimited ? " rateLimited" : ""
              }`
            );
          }
        } catch (error) {
          console.error(
            `[TELEGRAM-POLL] handle update ${String(id)} failed:`,
            error instanceof Error ? error.message : error
          );
        }
        if (typeof id === "number" && Number.isFinite(id)) {
          offset = id + 1;
          saveOffset(offset);
        }
      }
      if (ONCE) return;
    } catch (error) {
      console.error(
        "[TELEGRAM-POLL] getUpdates failed:",
        error instanceof Error ? error.message : error
      );
      if (ONCE) process.exit(1);
      await sleep(5_000);
    }
  }
}

void main();
