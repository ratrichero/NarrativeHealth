// RADAR-TG P4 — bot tự phục vụ (webhook Telegram).
//
// Kênh/group của người dùng thêm bot rồi gửi /start để đăng ký nhận alert
// Radar, /stop để tắt, /settings để xem trạng thái. Ba lớp an toàn:
//   1. Webhook bắt buộc header `X-Telegram-Bot-Api-Secret-Token` khớp
//      TELEGRAM_WEBHOOK_SECRET (timing-safe, fail-closed khi chưa set).
//   2. Rate limit theo chat (mặc định 5 lệnh/phút) chặn spam/loop.
//   3. Chỉ ba lệnh trên được xử lý; nội dung khác bỏ qua.
//
// Tách khỏi alert delivery: bot chỉ đọc/ghi `radar_subscribers`, không tự gửi
// alert — fan-out alert đọc các dòng ACTIVE như một kênh đích bình thường.

import { timingSafeEqual } from "node:crypto";
import {
  answerTelegramCallbackQuery,
  sendTelegramMessage,
  type TelegramInlineButton,
} from "@/lib/services/alert-delivery.service";
import {
  clearRadarSubscriberMinScore,
  readRadarSubscriber,
  setRadarSubscriberMinScore,
  stopRadarSubscriber,
  upsertRadarSubscriber,
  type RadarSubscriber,
} from "./subscribers";
import {
  handleAdminMessage,
  isAdminChat,
  type AdminBotDeps,
} from "@/lib/telegram/admin-bot";

export const TELEGRAM_WEBHOOK_SECRET_ENV = "TELEGRAM_WEBHOOK_SECRET";
export const TELEGRAM_BOT_RATE_LIMIT_ENV = "TELEGRAM_BOT_RATE_LIMIT_PER_MINUTE";
export const TELEGRAM_WEBHOOK_SECRET_HEADER = "x-telegram-bot-api-secret-token";
export const DEFAULT_BOT_RATE_LIMIT_PER_MINUTE = 5;
export const BOT_RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * So sánh timing-safe header `secret_token` của Telegram với env.
 * Fail-closed: chưa set env hoặc thiếu header → false (không có chế độ mở).
 */
export function verifyTelegramWebhookSecret(
  got: string | null | undefined,
  expected: string | null | undefined = process.env[TELEGRAM_WEBHOOK_SECRET_ENV]
): boolean {
  const secret = (expected ?? "").trim();
  if (!secret || !got) return false;
  const a = Buffer.from(secret, "utf8");
  const b = Buffer.from(got, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Số lệnh tối đa/chat/phút; giá trị hỏng kẹp về mặc định. */
export function botRateLimitPerMinute(
  raw: string | undefined = process.env[TELEGRAM_BOT_RATE_LIMIT_ENV]
): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_BOT_RATE_LIMIT_PER_MINUTE;
  return Math.min(60, Math.floor(value));
}

export interface ChatRateLimiter {
  allow: (chatId: string, now?: number) => boolean;
  reset: (chatId?: string) => void;
}

/**
 * Sliding window trong bộ nhớ, mỗi chat một hàng đợi timestamp. Đủ để chặn
 * spam lệnh (bot chạy một instance pm2); alert thật đi qua outbox riêng.
 */
export function createChatRateLimiter(
  options: { limit?: number; windowMs?: number } = {}
): ChatRateLimiter {
  const limit = Math.max(1, options.limit ?? botRateLimitPerMinute());
  const windowMs = options.windowMs ?? BOT_RATE_LIMIT_WINDOW_MS;
  const hits = new Map<string, number[]>();

  return {
    allow(chatId, now = Date.now()) {
      const cutoff = now - windowMs;
      const recent = (hits.get(chatId) ?? []).filter((at) => at > cutoff);
      if (recent.length >= limit) {
        hits.set(chatId, recent);
        return false;
      }
      recent.push(now);
      hits.set(chatId, recent);
      return true;
    },
    reset(chatId) {
      if (chatId) hits.delete(chatId);
      else hits.clear();
    },
  };
}

let sharedLimiter: ChatRateLimiter | null = null;

function defaultBotRateLimiter(): ChatRateLimiter {
  if (!sharedLimiter) sharedLimiter = createChatRateLimiter();
  return sharedLimiter;
}

export interface ParsedBotCommand {
  command: string;
  args: string;
}

/** `/settings reset` hoặc `/settings auto` → xoá ngưỡng riêng. */
export function isMinScoreResetArg(args: string): boolean {
  const raw = args.trim().toLowerCase();
  return raw === "reset" || raw === "auto";
}

/**
 * `/settings <score>`: chỉ nhận một số nguyên 0–100 (không dấu, không thập
 * phân). Trả null khi sai để handler phản hồi cú pháp, không ghi DB.
 */
export function parseMinScoreArg(args: string): number | null {
  const raw = args.trim();
  if (!/^(0|[1-9]\d{0,2})$/.test(raw)) return null;
  const score = Number(raw);
  return score >= 0 && score <= 100 ? score : null;
}

/** `/start`, `/start@BotName`, `/settings 80` → {command, args}. */
export function parseBotCommand(text: string): ParsedBotCommand | null {
  const match = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?(?:\s+([\s\S]*))?$/.exec(
    text.trim()
  );
  if (!match) return null;
  return { command: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

export interface TelegramBotMessage {
  chatId: string;
  /** 0 = chat không có topic. */
  threadId: number;
  chatType: string | null;
  title: string | null;
  telegramUserId: string | null;
  text: string;
}

/** Lấy message/channel_post đủ trường; thiếu chat id → null. */
export function extractBotMessage(update: unknown): TelegramBotMessage | null {
  const root = update as { message?: unknown; channel_post?: unknown } | null;
  const message = (root?.message ?? root?.channel_post) as
    | {
        text?: unknown;
        message_thread_id?: unknown;
        chat?: { id?: unknown; type?: unknown; title?: unknown; username?: unknown };
        from?: { id?: unknown };
      }
    | undefined;
  if (!message || typeof message.text !== "string") return null;

  const rawChatId = message.chat?.id;
  const chatId = typeof rawChatId === "number" || typeof rawChatId === "string" ? String(rawChatId) : "";
  if (!/^-?\d{1,20}$/.test(chatId)) return null;

  const thread = Number(message.message_thread_id);
  return {
    chatId,
    threadId: Number.isInteger(thread) && thread > 0 ? thread : 0,
    chatType: typeof message.chat?.type === "string" ? message.chat.type : null,
    title:
      typeof message.chat?.title === "string"
        ? message.chat.title
        : typeof message.chat?.username === "string"
          ? message.chat.username
          : null,
    telegramUserId:
      typeof message.from?.id === "number" || typeof message.from?.id === "string"
        ? String(message.from.id)
        : null,
    text: message.text,
  };
}

export function radarMenuRows(): TelegramInlineButton[][] {
  return [
    [
      { text: "📊 Xem trạng thái", callbackData: "radar:status" },
      { text: "▶️ Bật cảnh báo", callbackData: "radar:start" },
    ],
    [
      { text: "🛑 Tắt cảnh báo", callbackData: "radar:stop" },
      { text: "❓ Hướng dẫn", callbackData: "radar:help" },
    ],
    [
      { text: "🎯 Ngưỡng 60", callbackData: "radar:score:60" },
      { text: "🎯 Ngưỡng 70", callbackData: "radar:score:70" },
      { text: "🎯 Ngưỡng 80", callbackData: "radar:score:80" },
    ],
    [{ text: "♻️ Dùng ngưỡng chung", callbackData: "radar:score:reset" }],
  ];
}

export interface TelegramBotDeps {
  upsert: typeof upsertRadarSubscriber;
  stop: typeof stopRadarSubscriber;
  read: typeof readRadarSubscriber;
  setMinScore: typeof setRadarSubscriberMinScore;
  clearMinScore: typeof clearRadarSubscriberMinScore;
  reply: (
    chatId: string,
    threadId: number,
    text: string,
    buttons?: TelegramInlineButton[][]
  ) => Promise<boolean>;
  /** Trả lời callback_query để tắt trạng thái chờ của nút bấm. */
  answerCallback?: (callbackQueryId: string, text?: string) => Promise<unknown>;
}

export function telegramBotDeps(): TelegramBotDeps {
  return {
    upsert: upsertRadarSubscriber,
    stop: stopRadarSubscriber,
    read: readRadarSubscriber,
    setMinScore: setRadarSubscriberMinScore,
    clearMinScore: clearRadarSubscriberMinScore,
    reply: (chatId, threadId, text, buttons) =>
      sendTelegramMessage({
        chatId,
        ...(threadId > 0 ? { threadId } : {}),
        text,
        ...(buttons && buttons.length > 0 ? { buttonRows: buttons } : {}),
      }),
    answerCallback: (callbackQueryId, text) =>
      answerTelegramCallbackQuery({ callbackQueryId, ...(text ? { text } : {}) }),
  };
}

export interface BotHandleResult {
  handled: boolean;
  command?: string;
  rateLimited?: boolean;
}

export interface TelegramBotCallback {
  callbackId: string;
  chatId: string;
  threadId: number;
  chatType: string | null;
  title: string | null;
  telegramUserId: string | null;
  data: string;
}

/** Lấy callback_query từ nút inline; thiếu chat id hợp lệ → null. */
export function extractBotCallback(update: unknown): TelegramBotCallback | null {
  const query = (update as { callback_query?: unknown } | null)?.callback_query as
    | {
        id?: unknown;
        data?: unknown;
        from?: { id?: unknown };
        message?: {
          message_thread_id?: unknown;
          chat?: { id?: unknown; type?: unknown; title?: unknown; username?: unknown };
        };
      }
    | undefined;
  if (!query || typeof query.id !== "string" || typeof query.data !== "string") return null;
  const message = query.message;
  const rawChatId = message?.chat?.id;
  const chatId =
    typeof rawChatId === "number" || typeof rawChatId === "string" ? String(rawChatId) : "";
  if (!/^-?\d{1,20}$/.test(chatId)) return null;
  const thread = Number(message?.message_thread_id);
  return {
    callbackId: query.id,
    chatId,
    threadId: Number.isInteger(thread) && thread > 0 ? thread : 0,
    chatType: typeof message?.chat?.type === "string" ? message.chat.type : null,
    title:
      typeof message?.chat?.title === "string"
        ? message.chat.title
        : typeof message?.chat?.username === "string"
          ? message.chat.username
          : null,
    telegramUserId:
      typeof query.from?.id === "number" || typeof query.from?.id === "string"
        ? String(query.from.id)
        : null,
    data: query.data,
  };
}

type CallbackTarget =
  | { scope: "radar"; command: string; args: string }
  | { scope: "admin"; text: string };

/** Ánh xạ callback_data của nút menu sang lệnh tương ứng. */
export function mapCallbackData(data: string): CallbackTarget | null {
  const radar: Record<string, { command: string; args: string }> = {
    "radar:start": { command: "start", args: "" },
    "radar:stop": { command: "stop", args: "" },
    "radar:status": { command: "settings", args: "" },
    "radar:help": { command: "help", args: "" },
    "radar:score:reset": { command: "settings", args: "reset" },
  };
  if (radar[data]) return { scope: "radar", ...radar[data] };
  const score = /^radar:score:(\d{1,3})$/.exec(data);
  if (score) return { scope: "radar", command: "settings", args: score[1] };

  const admin: Record<string, string> = {
    "admin:help": "/help",
    "admin:status": "/status",
    "admin:p3": "/p3",
    "admin:logs": "/logs",
    "admin:top": "/top",
    "admin:refresh": "/refresh",
    "admin:refresh:confirm": "/refresh confirm",
    "admin:refresh:cancel": "/refresh cancel",
  };
  if (admin[data]) return { scope: "admin", text: admin[data] };
  return null;
}

function whereLabel(chatId: string, threadId: number): string {
  return threadId > 0 ? `chat ${chatId} / topic ${threadId}` : `chat ${chatId}`;
}

function statusLabel(subscriber: RadarSubscriber | null): string {
  if (!subscriber) return "chưa đăng ký";
  return subscriber.status === "ACTIVE" ? "đang bật" : "đang tắt";
}

/**
 * Xử lý một update đã qua xác thực secret. `deps`/`limiter` inject để test.
 * Luôn trả 200 ở route: Telegram retry non-2xx sẽ lặp lệnh.
 */
export async function handleTelegramUpdate(
  update: unknown,
  deps: TelegramBotDeps = telegramBotDeps(),
  limiter: ChatRateLimiter = defaultBotRateLimiter(),
  /** Chỉ đường DM admin — inject để test; mặc định dựng deps DB/LLM khi cần. */
  adminDeps?: AdminBotDeps
): Promise<BotHandleResult> {
  // Nút inline gửi callback_query thay cho lệnh gõ tay.
  const callback = extractBotCallback(update);
  if (callback) {
    if (!limiter.allow(callback.chatId)) {
      await deps.answerCallback?.(callback.callbackId, "Chậm lại một chút.").catch(() => undefined);
      return { handled: true, command: "callback", rateLimited: true };
    }
    await deps.answerCallback?.(callback.callbackId).catch(() => undefined);
    const target = mapCallbackData(callback.data);
    if (!target) return { handled: false };

    if (target.scope === "admin") {
      if (!(callback.chatType === "private" && isAdminChat(callback.chatId))) {
        return { handled: true, command: "callback" };
      }
      const admin = adminDeps ?? (await import("@/lib/telegram/admin-bot-database")).createTelegramAdminDeps();
      const result = await handleAdminMessage(
        { chatId: callback.chatId, threadId: callback.threadId, text: target.text },
        admin
      );
      return {
        handled: result.handled,
        ...(result.command ? { command: result.command } : {}),
      };
    }

    return handleRadarMessage(
      {
        chatId: callback.chatId,
        threadId: callback.threadId,
        chatType: callback.chatType,
        title: callback.title,
        telegramUserId: callback.telegramUserId,
        text: "",
      },
      { command: target.command, args: target.args },
      deps
    );
  }

  const message = extractBotMessage(update);
  if (!message) return { handled: false };

  // TELEGRAM-ADMIN-BOT: DM của admin (allowlist TELEGRAM_ADMIN_CHAT_IDS) đi
  // đường tương tác hệ thống; chat/group khác giữ nguyên bot Radar bên dưới.
  if (message.chatType === "private" && isAdminChat(message.chatId)) {
    if (!limiter.allow(message.chatId)) {
      return { handled: true, command: "admin", rateLimited: true };
    }
    const admin = adminDeps ?? (await import("@/lib/telegram/admin-bot-database")).createTelegramAdminDeps();
    const result = await handleAdminMessage(message, admin);
    return {
      handled: result.handled,
      ...(result.command ? { command: result.command } : {}),
    };
  }

  const parsed = parseBotCommand(message.text);
  if (!parsed) return { handled: false };

  if (!limiter.allow(message.chatId)) {
    return { handled: true, command: parsed.command, rateLimited: true };
  }

  return handleRadarMessage(message, parsed, deps);
}

async function handleRadarMessage(
  message: TelegramBotMessage,
  parsed: ParsedBotCommand,
  deps: TelegramBotDeps
): Promise<BotHandleResult> {
  const { chatId, threadId } = message;
  const menu = radarMenuRows();

  if (parsed.command === "start") {
    const subscriber = await deps.upsert({
      chatId,
      threadId,
      chatType: message.chatType,
      title: message.title,
      telegramUserId: message.telegramUserId,
    });
    await deps.reply(
      chatId,
      threadId,
      [
        `✅ Đã bật cảnh báo Radar cho ${whereLabel(chatId, threadId)}.`,
        subscriber?.minScore != null
          ? `Ngưỡng riêng: score ≥ ${subscriber.minScore}.`
          : "Dùng ngưỡng alert chung của hệ thống.",
        "",
        "Chọn nút bên dưới hoặc dùng /settings, /stop.",
        "Không phải khuyến nghị đầu tư.",
      ].join("\n"),
      menu
    );
    return { handled: true, command: "start" };
  }

  if (parsed.command === "help") {
    await deps.reply(
      chatId,
      threadId,
      [
        "🤖 Radar bot — chọn nút bên dưới để dùng nhanh.",
        "",
        "/start — bật cảnh báo Radar",
        "/settings — xem trạng thái, đặt ngưỡng riêng",
        "/stop — tắt cảnh báo",
        "Không phải khuyến nghị đầu tư.",
      ].join("\n"),
      menu
    );
    return { handled: true, command: "help" };
  }

  if (parsed.command === "stop") {
    const subscriber = await deps.stop(chatId, threadId);
    await deps.reply(
      chatId,
      threadId,
      subscriber
        ? `🛑 Đã tắt cảnh báo Radar cho ${whereLabel(chatId, threadId)}. Gửi /start để bật lại.`
        : `Chat này chưa đăng ký nhận cảnh báo Radar. Gửi /start để bật.`,
      menu
    );
    return { handled: true, command: "stop" };
  }

  if (parsed.command === "settings") {
    if (isMinScoreResetArg(parsed.args)) {
      const existing = await deps.read(chatId, threadId);
      if (!existing) {
        await deps.reply(
          chatId,
          threadId,
          "Chat này chưa đăng ký nhận cảnh báo Radar. Gửi /start trước, rồi /settings reset.",
          menu
        );
        return { handled: true, command: "settings" };
      }
      if (existing.minScore == null) {
        await deps.reply(
          chatId,
          threadId,
          `ℹ️ ${whereLabel(chatId, threadId)} đang dùng ngưỡng alert chung (chưa có ngưỡng riêng).`,
          menu
        );
        return { handled: true, command: "settings" };
      }

      const cleared = await deps.clearMinScore(chatId, threadId);
      await deps.reply(
        chatId,
        threadId,
        cleared
          ? `✅ Đã xoá ngưỡng riêng cho ${whereLabel(chatId, threadId)}; quay lại ngưỡng alert chung. /settings để xem lại.`
          : `Chat này chưa đăng ký nhận cảnh báo Radar. Gửi /start trước, rồi /settings reset.`,
        menu
      );
      return { handled: true, command: "settings" };
    }

    if (parsed.args) {
      const minScore = parseMinScoreArg(parsed.args);
      if (minScore === null) {
        await deps.reply(
          chatId,
          threadId,
          "⚠️ Ngưỡng phải là số nguyên 0–100, hoặc /settings reset để về ngưỡng chung. Ví dụ: /settings 80",
          menu
        );
        return { handled: true, command: "settings" };
      }

      const subscriber = await deps.setMinScore(chatId, threadId, minScore);
      await deps.reply(
        chatId,
        threadId,
        subscriber
          ? `✅ Đã đặt ngưỡng score ≥ ${minScore} cho ${whereLabel(chatId, threadId)}. /settings để xem lại.`
          : "Chat này chưa đăng ký nhận cảnh báo Radar. Gửi /start trước, rồi /settings <0–100>.",
        menu
      );
      return { handled: true, command: "settings" };
    }

    const subscriber = await deps.read(chatId, threadId);
    await deps.reply(
      chatId,
      threadId,
      [
        `⚙️ Cảnh báo Radar — ${statusLabel(subscriber)}`,
        `Kênh: ${whereLabel(chatId, threadId)}`,
        subscriber?.minScore != null
          ? `Ngưỡng riêng: score ≥ ${subscriber.minScore}`
          : "Ngưỡng: dùng cấu hình chung",
        "Chọn nút bên dưới để đổi ngưỡng hoặc bật/tắt cảnh báo.",
      ].join("\n"),
      menu
    );
    return { handled: true, command: "settings" };
  }

  return { handled: false, command: parsed.command };
}
