// TELEGRAM-ADMIN-BOT — bot DM tương tác trực tiếp với hệ thống cho admin.
//
// Chỉ chat DM nằm trong `TELEGRAM_ADMIN_CHAT_IDS` mới vào đường này (mặc định
// rỗng = tắt, fail-closed). Chat khác vẫn dùng bot Radar (/start /stop
// /settings) như cũ. Các lệnh:
//   /help, /status, /p3, /logs        — đọc trạng thái vận hành
//   /top, /coin <symbol>, /narrative <name> — dữ liệu nhanh
//   /refresh [confirm|cancel]         — chạy refresh production (xác nhận 2 bước)
//   câu hỏi tự do                     — hỏi đáp qua chat orchestrator (LLM + tool)
//
// Không viết logic DB/LLM ở đây: `AdminBotDeps` inject để test thuần.

import type { TelegramInlineButton } from "@/lib/services/alert-delivery.service";

export const TELEGRAM_ADMIN_CHAT_IDS_ENV = "TELEGRAM_ADMIN_CHAT_IDS";
export const ADMIN_REFRESH_CONFIRM_TTL_MS = 5 * 60_000;
const TELEGRAM_TEXT_LIMIT = 3900;

export function parseAdminChatIds(raw?: string): string[] {
  const source = raw === undefined ? (process.env.TELEGRAM_ADMIN_CHAT_IDS ?? "") : raw;
  const out: string[] = [];
  for (const part of source.split(/[\s,]+/)) {
    const id = part.trim();
    if (/^-?\d{1,20}$/.test(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export function isAdminChat(chatId: string, raw?: string): boolean {
  const source = raw === undefined ? (process.env.TELEGRAM_ADMIN_CHAT_IDS ?? "") : raw;
  return parseAdminChatIds(source).includes(chatId);
}

export function splitTelegramText(text: string, max = TELEGRAM_TEXT_LIMIT): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chunks: string[] = [];
  let rest = trimmed;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export interface AdminCommand {
  command: string;
  args: string;
}

export function parseAdminCommand(text: string): AdminCommand | null {
  const match = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?(?:\s+([\s\S]*))?$/.exec(
    text.trim()
  );
  if (!match) return null;
  return { command: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

export interface AdminBotMessage {
  chatId: string;
  threadId: number;
  text: string;
}

export interface AdminRefreshStartResult {
  ok: boolean;
  message: string;
}

export interface AdminBotDeps {
  status: () => Promise<string>;
  p3: () => Promise<string>;
  logs: () => Promise<string>;
  tool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  ask: (question: string) => Promise<string>;
  startRefresh: () => Promise<AdminRefreshStartResult>;
  reply: (
    chatId: string,
    threadId: number,
    text: string,
    buttons?: TelegramInlineButton[][]
  ) => Promise<boolean>;
}

export function adminMenuRows(): TelegramInlineButton[][] {
  return [
    [
      { text: "🩺 Trạng thái", callbackData: "admin:status" },
      { text: "🧬 P3", callbackData: "admin:p3" },
    ],
    [
      { text: "📜 Logs", callbackData: "admin:logs" },
      { text: "📊 Top coin", callbackData: "admin:top" },
    ],
    [
      { text: "🔄 Refresh", callbackData: "admin:refresh" },
      { text: "❓ Help", callbackData: "admin:help" },
    ],
  ];
}

function refreshMenuRows(): TelegramInlineButton[][] {
  return [
    [
      { text: "✅ Xác nhận refresh", callbackData: "admin:refresh:confirm" },
      { text: "❌ Huỷ", callbackData: "admin:refresh:cancel" },
    ],
  ];
}

export interface AdminHandleResult {
  handled: boolean;
  command?: string;
}

const pendingRefresh = new Map<string, number>();

export function resetPendingRefreshForTests(): void {
  pendingRefresh.clear();
}

function isErr(value: unknown): string | null {
  if (value && typeof value === "object" && "error" in value) {
    const err = (value as { error?: unknown }).error;
    if (typeof err === "string" && err.trim()) return err;
  }
  return null;
}

function num(value: unknown, digits = 1): string {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(digits);
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value).toFixed(digits);
  }
  return "—";
}

function fmt(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return String(Math.round(value * 100) / 100);
  return String(value);
}

export function formatCoinResult(health: unknown, metrics: unknown): string {
  const error = isErr(health) ?? isErr(metrics);
  if (error) return `⚠️ ${error}`;
  const h = (health ?? {}) as Record<string, unknown>;
  const m = (metrics ?? {}) as Record<string, unknown>;
  const lines = [
    `🪙 ${fmt(h.symbol)} — ${fmt(h.date)}`,
    `Health: ${num(h.healthScore)} (Δ ${num(h.scoreChange)}) · signal: ${fmt(h.signal)}`,
  ];
  if (h.reason) lines.push(`Lý do: ${fmt(h.reason)}`);
  lines.push(
    `Trend ${num(m.trendScore)} · Volume ${num(m.volumeScore)} · Momentum ${num(m.momentumScore)}`,
    `RSI14 ${num(m.rsi14)} · EMA21 ${num(m.ema20)} · ATR14 ${num(m.atr14)}`,
    `Funding ${fmt(m.fundingRate)} · OI ${fmt(m.openInterest)}`
  );
  return lines.join("\n");
}

export function formatNarrativeResult(value: unknown): string {
  const error = isErr(value);
  if (error) return `⚠️ ${error}`;
  const d = (value ?? {}) as Record<string, unknown>;
  const top = Array.isArray(d.topCoins) ? d.topCoins.join(", ") : "—";
  return [
    `🧩 ${fmt(d.narrative)} — ${fmt(d.date)}`,
    `Health: ${num(d.healthScore)} (Δ ${num(d.scoreChange)})`,
    `Coin: ${fmt(d.coinCount)} · breadth: ${fmt(d.breadth)}`,
    `Top coins: ${top}`,
  ].join("\n");
}

export function formatTopResult(value: unknown): string {
  const error = isErr(value);
  if (error) return `⚠️ ${error}`;
  const d = (value ?? {}) as { date?: unknown; topCoins?: unknown[] };
  const rows = Array.isArray(d.topCoins) ? d.topCoins : [];
  if (rows.length === 0) return `📊 Top recommendations — ${fmt(d.date)}\nChưa có dữ liệu.`;
  const lines = [`📊 Top recommendations — ${fmt(d.date)}`];
  rows.forEach((raw, i) => {
    const c = (raw ?? {}) as Record<string, unknown>;
    lines.push(
      `${i + 1}. ${fmt(c.symbol)} — composite ${num(c.composite)} · health ${num(c.healthScore)} · trend ${num(c.trend)} · signal ${fmt(c.signal)}`
    );
  });
  return lines.join("\n");
}

const HELP_TEXT = [
  "🤖 NarrativeHealth admin bot",
  "",
  "Bấm nút menu bên dưới hoặc dùng lệnh:",
  "/status — trạng thái hệ thống, dữ liệu, cảnh báo",
  "/p3 — lượt P3 gần nhất + narrative lỗi",
  "/logs — 5 lượt scheduler gần nhất",
  "/top — top 3 coin theo composite",
  "/coin <SYMBOL> — health + metrics trong DB",
  "/narrative <tên> — health của narrative",
  "/refresh — chạy refresh production (cần xác nhận)",
  "",
  "Gõ câu hỏi tự do để hỏi dữ liệu (vd: health của BTC hôm nay?).",
  "Không phải khuyến nghị đầu tư.",
].join("\n");

function refreshPrompt(): string {
  return [
    "⚠️ /refresh sẽ chạy pipeline refresh dữ liệu ngay trên production (vài phút).",
    `Gửi /refresh confirm trong ${ADMIN_REFRESH_CONFIRM_TTL_MS / 60_000} phút để xác nhận, hoặc /refresh cancel để huỷ.`,
  ].join("\n");
}

/**
 * Xử lý một tin nhắn từ chat admin (đã qua xác thực webhook + allowlist).
 * Không bao giờ throw ra ngoài: lỗi được trả lời gọn trong chat.
 */
export async function handleAdminMessage(
  message: AdminBotMessage,
  deps: AdminBotDeps,
  now = Date.now()
): Promise<AdminHandleResult> {
  const { chatId, threadId } = message;
  const text = message.text.trim();
  if (!text) return { handled: false };

  const reply = async (out: string, buttons: TelegramInlineButton[][] = adminMenuRows()) =>
    deps.reply(chatId, threadId, out, buttons);

  const parsed = parseAdminCommand(text);
  if (!parsed) {
    try {
      const answer = await deps.ask(text.slice(0, 2000));
      await reply(answer?.trim() || "…không có phản hồi.");
    } catch {
      await reply("⚠️ Lỗi khi gọi trợ lý chat. Thử lại sau.");
    }
    return { handled: true, command: "ask" };
  }

  const { command, args } = parsed;

  if (command === "start" || command === "help") {
    await reply(HELP_TEXT);
    return { handled: true, command };
  }

  if (command === "status" || command === "p3" || command === "logs") {
    try {
      const out =
        command === "status"
          ? await deps.status()
          : command === "p3"
            ? await deps.p3()
            : await deps.logs();
      await reply(out || "…");
    } catch {
      await reply(`⚠️ Không đọc được ${command}. Kiểm tra DB/Next rồi thử lại.`);
    }
    return { handled: true, command };
  }

  if (command === "top") {
    try {
      await reply(formatTopResult(await deps.tool("get_top_recommendations", {})));
    } catch {
      await reply("⚠️ Không lấy được top recommendations.");
    }
    return { handled: true, command };
  }

  if (command === "coin") {
    if (!args) {
      await reply("Cú pháp: /coin <SYMBOL> — ví dụ /coin BTC");
      return { handled: true, command };
    }
    const symbol = args.split(/\s+/)[0].replace(/^\$/, "").toUpperCase();
    try {
      const [health, metrics] = await Promise.all([
        deps.tool("get_coin_health", { symbol }),
        deps.tool("get_coin_metrics", { symbol }),
      ]);
      await reply(formatCoinResult(health, metrics));
    } catch {
      await reply("⚠️ Không lấy được dữ liệu coin.");
    }
    return { handled: true, command };
  }

  if (command === "narrative") {
    if (!args) {
      await reply("Cú pháp: /narrative <tên> — ví dụ /narrative AI");
      return { handled: true, command };
    }
    try {
      await reply(formatNarrativeResult(await deps.tool("get_narrative_health", { name: args })));
    } catch {
      await reply("⚠️ Không lấy được dữ liệu narrative.");
    }
    return { handled: true, command };
  }

  if (command === "refresh") {
    const arg = args.toLowerCase();
    if (arg === "confirm") {
      const expires = pendingRefresh.get(chatId);
      if (!expires || expires < now) {
        pendingRefresh.delete(chatId);
        await reply("Không có yêu cầu refresh đang chờ (hoặc đã hết hạn 5 phút). Gửi /refresh trước.");
        return { handled: true, command };
      }
      pendingRefresh.delete(chatId);
      try {
        const result = await deps.startRefresh();
        await reply(result.message);
      } catch {
        await reply("⚠️ Không gửi được lệnh refresh.");
      }
      return { handled: true, command };
    }
    if (arg === "cancel") {
      pendingRefresh.delete(chatId);
      await reply("Đã huỷ yêu cầu refresh.");
      return { handled: true, command };
    }
    if (arg !== "") {
      await reply("Cú pháp: /refresh · /refresh confirm · /refresh cancel");
      return { handled: true, command };
    }
    pendingRefresh.set(chatId, now + ADMIN_REFRESH_CONFIRM_TTL_MS);
    await reply(refreshPrompt(), refreshMenuRows());
    return { handled: true, command };
  }

  await reply("Lệnh không hỗ trợ. Gửi /help để xem danh sách.");
  return { handled: true, command };
}
