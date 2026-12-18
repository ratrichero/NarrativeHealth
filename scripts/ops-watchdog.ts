/**
 * OPS-WATCHDOG — kiểm tra dịch vụ định kỳ (cron 5 phút) và gửi Telegram khi
 * Next.js hoặc FastAPI chết, không phụ thuộc DB/app.
 *
 * State: `.deploy-state/watchdog-state.json` (cạnh state của deploy).
 * Env: TELEGRAM_BOT_TOKEN + RADAR_TELEGRAM_TARGETS (hoặc TELEGRAM_CHAT_ID),
 *      OPS_WATCHDOG_COOLDOWN_MINUTES (mặc định 30).
 *
 * Usage: set -a && . ./.env && set +a && npx tsx scripts/ops-watchdog.ts
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  buildWatchdogAlertMessage,
  buildWatchdogRecoverMessage,
  decideWatchdogAction,
  parseCooldownMinutes,
  type ServiceCheck,
  type WatchdogState,
} from "../src/lib/ops/watchdog";
import { inspectRadarTelegramTargets } from "../src/lib/settings/radar-telegram-targets";

const NEXT_URL = process.env.OPS_WATCHDOG_NEXT_URL ?? "http://127.0.0.1:3000/api/health";
const BACKEND_URL = process.env.OPS_WATCHDOG_BACKEND_URL ?? "http://127.0.0.1:8000/api/health";
const STATE_PATH = resolve(
  process.cwd(),
  process.env.OPS_WATCHDOG_STATE_PATH ?? ".deploy-state/watchdog-state.json"
);

async function checkService(name: string, url: string): Promise<ServiceCheck> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { name, ok: false, detail: `HTTP ${res.status}` };
    if (name === "nextjs-dashboard") {
      const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
      if (!body || body.ok !== true) return { name, ok: false, detail: "health ok != true" };
    }
    return { name, ok: true };
  } catch (error) {
    return {
      name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function readState(): WatchdogState {
  try {
    if (!existsSync(STATE_PATH)) return { down: false, lastAlertAt: null };
    const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as Partial<WatchdogState>;
    return {
      down: parsed.down === true,
      lastAlertAt: typeof parsed.lastAlertAt === "string" ? parsed.lastAlertAt : null,
    };
  } catch {
    return { down: false, lastAlertAt: null };
  }
}

function writeState(state: WatchdogState): void {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state), "utf8");
}

async function sendTelegram(text: string): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return 0;
  const chatIds: Array<{ chatId: string; threadId?: number }> = [];
  for (const target of inspectRadarTelegramTargets(process.env.RADAR_TELEGRAM_TARGETS).targets) {
    chatIds.push({ chatId: target.chatId, threadId: target.threadId });
  }
  const legacy = process.env.TELEGRAM_CHAT_ID?.trim();
  if (legacy && !chatIds.some((c) => c.chatId === legacy && !c.threadId)) {
    chatIds.push({ chatId: legacy });
  }
  let delivered = 0;
  for (const { chatId, threadId } of chatIds) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          ...(threadId ? { message_thread_id: threadId } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) delivered += 1;
    } catch {
      // best-effort; lần cron sau thử lại
    }
  }
  return delivered;
}

async function main(): Promise<void> {
  const checks = await Promise.all([
    checkService("nextjs-dashboard", NEXT_URL),
    checkService("fastapi-backend", BACKEND_URL),
  ]);
  const state = readState();
  const now = new Date();
  const cooldownMs = parseCooldownMinutes(process.env.OPS_WATCHDOG_COOLDOWN_MINUTES) * 60_000;
  const action = decideWatchdogAction(checks, state, now.getTime(), cooldownMs);

  if (action === "none") {
    if (checks.some((c) => !c.ok)) {
      console.log(`[watchdog] ${now.toISOString()} failing (cooldown): ${checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
    }
    return;
  }

  const message =
    action === "alert"
      ? buildWatchdogAlertMessage(checks, now)
      : buildWatchdogRecoverMessage(checks, now);
  const delivered = await sendTelegram(message);
  if (action === "alert" && delivered === 0) {
    // Chưa gửi được (chưa cấu hình kênh hoặc mạng lỗi) → giữ state để thử lại.
    console.warn(`[watchdog] ${now.toISOString()} alert not delivered (channels=0)`);
    return;
  }
  writeState({
    down: action === "alert",
    lastAlertAt: action === "alert" ? now.toISOString() : state.lastAlertAt,
  });
  console.log(`[watchdog] ${now.toISOString()} action=${action} channels=${delivered}`);
}

main().catch((error) => {
  console.error("[watchdog] FAILED:", error);
  process.exit(1);
});
