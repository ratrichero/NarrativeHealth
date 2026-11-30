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

/**
 * Kênh nào đã cấu hình đủ tham số — nguồn sự thật duy nhất cho "kênh nào đang
 * bật". Dispatcher dùng nó để bỏ qua kênh thiếu env; health dùng nó để báo
 * trạng thái neo. Thêm kênh mới chỉ sửa ở đây, không phải ở nơi gọi.
 */
export interface AlertChannels {
  telegram: boolean;
  webhook: boolean;
  email: boolean;
  /** Có tham số nhưng chưa đủ (vd token mà thiếu chat id) — kênh luôn bị bỏ qua. */
  partial: boolean;
  /** Tên các kênh đã cấu hình đầy đủ, theo thứ tự gửi. */
  names: string[];
}

export function describeAlertChannels(env: NodeJS.ProcessEnv = process.env): AlertChannels {
  const has = (name: string) => !!env[name];
  const telegram = has("TELEGRAM_BOT_TOKEN") && has("TELEGRAM_CHAT_ID");
  const webhook = has("ALERT_WEBHOOK_URL");
  const email = has("RESEND_API_KEY") && has("ALERT_EMAIL_FROM") && has("ALERT_EMAIL_TO");
  const partial =
    ((has("TELEGRAM_BOT_TOKEN") || has("TELEGRAM_CHAT_ID")) && !telegram) ||
    ((has("RESEND_API_KEY") || has("ALERT_EMAIL_FROM") || has("ALERT_EMAIL_TO")) && !email);
  const names: string[] = [];
  if (telegram) names.push("Telegram");
  if (webhook) names.push("Webhook");
  if (email) names.push("Email");
  return { telegram, webhook, email, partial, names };
}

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

async function sendTelegram(text: string): Promise<boolean> {
  const { telegram } = describeAlertChannels();
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!telegram || !token || !chatId) return false;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (error) {
    console.error("[alert-delivery] Telegram failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

async function sendWebhook(
  payload: AlertDeliveryPayload,
  text: string = formatAlertText(payload)
): Promise<boolean> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!describeAlertChannels().webhook || !url) return false;

  try {
    const res = await fetch(url, {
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
  const { email } = describeAlertChannels();
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ALERT_EMAIL_FROM;
  const to = process.env.ALERT_EMAIL_TO;
  if (!email || !apiKey || !from || !to) return false;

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
export async function dispatchCustomText(label: string, text: string): Promise<number> {
  const payload: AlertDeliveryPayload = {
    ruleId: 0,
    ruleName: label,
    triggerType: "DAILY_DIGEST",
  };
  const results = await Promise.all([
    sendTelegram(text),
    sendWebhook(payload, text),
    sendEmail(payload, text),
  ]);
  return results.filter(Boolean).length;
}
