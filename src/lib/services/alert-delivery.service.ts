/**
 * ALERT-02 — Alert delivery channels (env-driven, all optional, fail-soft).
 *
 * Một alert fire được dispatch đồng thời qua các kênh đã cấu hình:
 *   • Telegram  — TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *   • Webhook   — ALERT_WEBHOOK_URL (POST JSON: { rule, alert, text })
 *   • Email     — RESEND_API_KEY + ALERT_EMAIL_FROM + ALERT_EMAIL_TO
 *                 (Resend REST API, không cần thêm SDK)
 *
 * Mọi kênh đều best-effort: lỗi kênh không làm vỡ evaluation loop, chỉ được
 * đếm/log. Không cấu hình kênh nào → dispatch là no-op (0) — hệ thống vẫn
 * hoạt động đúng như trước khi có delivery.
 */

import { safeFetch } from "@/lib/net/safe-fetch";
import { buildRadarTelegramTargets, type RadarTelegramTarget } from "@/lib/settings/radar-telegram-targets";

export interface AlertDeliveryRule {
  id: number;
  name: string;
  triggerType: string;
}

export interface AlertDeliveryPayload {
  ruleId: number;
  ruleName: string;
  triggerType: string;
  coinId?: number;
  coinSymbol?: string;
  coinName?: string;
  value?: number;
  threshold?: number | null;
  date?: string;
}

function formatAlertText(p: AlertDeliveryPayload): string {
  const where = p.coinSymbol ? `${p.coinSymbol} (${p.coinName ?? ""})` : "toàn hệ thống";
  return [
    `🚨 [NarrativeHealth] Alert: ${p.ruleName}`,
    ``,
    `Coin: ${where}`,
    `Trigger: ${p.triggerType}`,
    p.value !== undefined ? `Giá trị: ${p.value.toFixed(1)} | Ngưỡng: ${p.threshold ?? "—"}` : "",
    p.date ? `Ngày: ${p.date}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface TelegramInlineButton {
  text: string;
  /** Nút mở URL (không cần callback). */
  url?: string;
  /** Nút bấm gửi callback_query về bot (tối đa 64 byte). */
  callbackData?: string;
}

function inlineButtonPayload(button: TelegramInlineButton): Record<string, string> {
  if (button.callbackData) return { text: button.text, callback_data: button.callbackData };
  return { text: button.text, url: button.url ?? "" };
}

export interface TelegramMessageInput {
  chatId: string | number;
  /** Topic trong group forum (`message_thread_id`). */
  threadId?: number | string | null;
  /** Gửi dạng HTML (`parse_mode: HTML`). Truyền `html` hoặc `text`, không cả hai. */
  html?: string;
  text?: string;
  /** Inline buttons một hàng (URL hoặc callback_data). */
  buttons?: TelegramInlineButton[];
  /** Nhiều hàng nút menu (URL hoặc callback_data). */
  buttonRows?: TelegramInlineButton[][];
  /** Mặc định lấy `TELEGRAM_BOT_TOKEN`; cho phép truyền để test/nhiều bot. */
  token?: string | null;
  timeoutMs?: number;
}

/** Escape cho `parse_mode: HTML` (Telegram chỉ cần &, <, >; escape cả nháy cho href). */
export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface TelegramDeliveryResult {
  ok: boolean;
  /** HTTP status khi Telegram trả lỗi. */
  status?: number;
  /** 429: Telegram trả `parameters.retry_after` — outbox dùng để hẹn lần sau. */
  retryAfterSeconds?: number;
  error?: string;
}

/**
 * RADAR-TG: adapter Telegram dùng lại được — nhiều chat/topic, HTML và nút
 * deep link. Tách khỏi `sendTelegram` (một chat từ env) để Radar gửi được
 * đồng thời kênh công khai, group trả phí và DM admin. Best-effort: lỗi mạng
 * trả `{ok:false}`, không throw.
 */
export async function deliverTelegramMessage(
  input: TelegramMessageInput
): Promise<TelegramDeliveryResult> {
  const token = (input.token ?? process.env.TELEGRAM_BOT_TOKEN)?.trim();
  const chatId = String(input.chatId ?? "").trim();
  const content = input.html ?? input.text ?? "";
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN chưa set" };
  if (!chatId) return { ok: false, error: "chat_id rỗng" };
  if (!content.trim()) return { ok: false, error: "nội dung rỗng" };

  const threadId = Number(input.threadId);
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text: content,
    link_preview_options: { is_disabled: true },
    ...(input.html ? { parse_mode: "HTML" } : {}),
    ...(Number.isInteger(threadId) && threadId > 0 ? { message_thread_id: threadId } : {}),
    ...(() => {
      const rows =
        input.buttonRows && input.buttonRows.length > 0
          ? input.buttonRows
          : input.buttons && input.buttons.length > 0
            ? [input.buttons]
            : null;
      return rows
        ? { reply_markup: { inline_keyboard: rows.map((row) => row.map(inlineButtonPayload)) } }
        : {};
    })(),
  };

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 8000),
    });
    if (res.ok) return { ok: true, status: res.status };

    // 429: `parameters.retry_after` là nguồn duy nhất đáng tin để hẹn lần sau
    // (Telegram có thể phạt nặng hơn nếu gửi lại sớm).
    const errorBody = (await res.json().catch(() => null)) as
      | { description?: string; parameters?: { retry_after?: unknown } }
      | null;
    const retryAfter = Number(errorBody?.parameters?.retry_after);
    console.error(
      `[alert-delivery] Telegram rejected chat=${chatId} thread=${threadId || "-"} status=${res.status}`
    );
    return {
      ok: false,
      status: res.status,
      ...(Number.isFinite(retryAfter) && retryAfter > 0
        ? { retryAfterSeconds: Math.ceil(retryAfter) }
        : {}),
      error: errorBody?.description
        ? `Telegram ${res.status}: ${errorBody.description}`
        : `Telegram ${res.status}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[alert-delivery] Telegram failed:", message);
    return { ok: false, error: message };
  }
}

/** Wrapper boolean cho caller cũ (guard/heartbeat/digest/radar P1). */
export async function sendTelegramMessage(input: TelegramMessageInput): Promise<boolean> {
  return (await deliverTelegramMessage(input)).ok;
}

/** Trả lời callback_query để Telegram tắt trạng thái chờ trên nút bấm. */
export async function answerTelegramCallbackQuery(input: {
  callbackQueryId: string;
  text?: string;
  token?: string | null;
}): Promise<boolean> {
  const token = (input.token ?? process.env.TELEGRAM_BOT_TOKEN)?.trim();
  if (!token || !input.callbackQueryId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: input.callbackQueryId,
        ...(input.text ? { text: input.text } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Đăng ký danh sách lệnh hiển thị trong nút Menu của bot. */
export async function setTelegramBotCommands(
  commands: { command: string; description: string }[],
  options: { token?: string | null; scope?: Record<string, unknown> } = {}
): Promise<boolean> {
  const token = (options.token ?? process.env.TELEGRAM_BOT_TOKEN)?.trim();
  if (!token || commands.length === 0) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        commands,
        ...(options.scope ? { scope: options.scope } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendTelegram(text: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;
  return sendTelegramMessage({ token, chatId, text });
}

async function sendWebhook(
  payload: AlertDeliveryPayload,
  text: string = formatAlertText(payload)
): Promise<boolean> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return false;

  try {
    const res = await safeFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.ALERT_WEBHOOK_SECRET
          ? { "X-Webhook-Secret": process.env.ALERT_WEBHOOK_SECRET }
          : {}),
      },
      body: JSON.stringify({ rule: payload.ruleName, alert: payload, text }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (error) {
    console.error("[alert-delivery] Webhook failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

async function sendEmail(
  payload: AlertDeliveryPayload,
  text: string = formatAlertText(payload)
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ALERT_EMAIL_FROM;
  const to = process.env.ALERT_EMAIL_TO;
  if (!apiKey || !from || !to) return false;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: to.split(",").map((s) => s.trim()).filter(Boolean),
        subject: `🚨 Alert: ${payload.ruleName}${payload.coinSymbol ? ` — ${payload.coinSymbol}` : ""}`,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (error) {
    console.error("[alert-delivery] Email failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Dispatch an alert to all configured channels.
 * Returns the number of channels that accepted the message.
 */
export async function dispatchAlert(
  rule: AlertDeliveryRule,
  detail: Record<string, unknown>
): Promise<number> {
  const payload: AlertDeliveryPayload = {
    ruleId: rule.id,
    ruleName: rule.name,
    triggerType: rule.triggerType,
    coinId: typeof detail.coinId === "number" ? detail.coinId : undefined,
    coinSymbol: typeof detail.coinSymbol === "string" ? detail.coinSymbol : undefined,
    coinName: typeof detail.coinName === "string" ? detail.coinName : undefined,
    value: typeof detail.value === "number" ? detail.value : undefined,
    threshold: typeof detail.threshold === "number" ? detail.threshold : undefined,
    date: typeof detail.date === "string" ? detail.date : undefined,
  };

  const text = formatAlertText(payload);
  const results = await Promise.all([sendTelegram(text), sendWebhook(payload), sendEmail(payload)]);
  return results.filter(Boolean).length;
}

/**
 * BT-08 — Gửi một message tùy ý (không qua alert rule) đến mọi kênh đã cấu hình.
 * Dùng cho daily backtest digest. Trả về số kênh nhận được — 0 nghĩa là chưa
 * cấu hình kênh nào (caller không nên đánh dấu "đã gửi").
 */
/**
 * Gửi text tới các kênh Telegram của Radar (target DB/env + subscriber /start)
 * để alert vận hành/catalyst cũng tới kênh người dùng đang theo dõi. Lỗi đọc
 * config/DB được nuốt — kênh alert cũ vẫn chạy bình thường.
 *
 * Nếu `TELEGRAM_CHAT_ID` trùng một target không có topic thì bỏ qua target đó
 * để không gửi hai lần cùng một chat.
 */
async function sendRadarTelegram(text: string): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return 0;

  let targets: RadarTelegramTarget[] = [];
  try {
    const [config, subscribers] = await Promise.all([
      import("@/lib/settings/radar-config"),
      import("@/lib/radar/subscribers"),
    ]);
    await config.readRadarRuntimeConfig();
    const runtime = config.peekRadarRuntimeConfig();
    const active = await subscribers.readActiveRadarSubscribers().catch((error: unknown) => {
      console.warn(
        "[alert-delivery] Không đọc được radar_subscribers:",
        error instanceof Error ? error.message : String(error)
      );
      return [];
    });
    targets = buildRadarTelegramTargets(runtime.telegramTargets ?? [], active);
  } catch (error) {
    console.warn(
      "[alert-delivery] Không đọc được kênh Telegram Radar:",
      error instanceof Error ? error.message : String(error)
    );
    return 0;
  }

  const legacyChatId = process.env.TELEGRAM_CHAT_ID?.trim();
  let delivered = 0;
  for (const target of targets) {
    if (legacyChatId && !target.threadId && target.chatId === legacyChatId) continue;
    const ok = await sendTelegramMessage({
      token,
      chatId: target.chatId,
      threadId: target.threadId ?? null,
      text,
    });
    if (ok) delivered += 1;
  }
  return delivered;
}

export async function dispatchCustomText(label: string, text: string): Promise<number> {
  const payload: AlertDeliveryPayload = {
    ruleId: 0,
    ruleName: label,
    triggerType: "DAILY_DIGEST",
  };
  const [telegram, webhook, email, radarTelegram] = await Promise.all([
    sendTelegram(text),
    sendWebhook(payload, text),
    sendEmail(payload, text),
    sendRadarTelegram(text),
  ]);
  return (telegram ? 1 : 0) + (webhook ? 1 : 0) + (email ? 1 : 0) + radarTelegram;
}
