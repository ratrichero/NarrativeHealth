// OPS-WATCHDOG — logic thuần cho script `scripts/ops-watchdog.ts`.
//
// Script chạy bằng cron trên VPS, gọi /api/health của Next và FastAPI. Nếu
// một dịch vụ lỗi, gửi cảnh báo Telegram (có cooldown, mặc định 30 phút).
// Khi tất cả hồi lại, gửi một tin "đã hồi phục". Không phụ thuộc DB để vẫn
// cảnh báo được khi DB sập.

export interface ServiceCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface WatchdogState {
  down: boolean;
  lastAlertAt: string | null;
}

export type WatchdogAction = "none" | "alert" | "recover";

export const DEFAULT_WATCHDOG_COOLDOWN_MINUTES = 30;

/** Chọn hành động dựa trên kết quả check và state lần trước. */
export function decideWatchdogAction(
  checks: readonly ServiceCheck[],
  state: WatchdogState,
  nowMs: number,
  cooldownMs: number
): WatchdogAction {
  const failing = checks.filter((c) => !c.ok);
  if (failing.length === 0) {
    return state.down ? "recover" : "none";
  }
  if (state.down && state.lastAlertAt !== null) {
    const at = Date.parse(state.lastAlertAt);
    if (Number.isFinite(at) && nowMs - at < cooldownMs) return "none";
  }
  return "alert";
}

export function buildWatchdogAlertMessage(
  checks: readonly ServiceCheck[],
  now: Date
): string {
  const failing = checks.filter((c) => !c.ok);
  const lines = [
    `⚠️ [NarrativeHealth] Dịch vụ lỗi hoặc không phản hồi — ${now.toISOString()}`,
    "",
  ];
  for (const check of failing) {
    const detail = check.detail ? `: ${check.detail}` : "";
    lines.push(`- ${check.name}${detail}`);
  }
  lines.push("", "Kiểm tra: pm2 list, log pm2 và /tmp/deploy.log trên VPS.");
  return lines.join("\n");
}

export function buildWatchdogRecoverMessage(
  checks: readonly ServiceCheck[],
  now: Date
): string {
  return [
    `✅ [NarrativeHealth] Dịch vụ đã hồi phục — ${now.toISOString()}`,
    "",
    checks.map((c) => `- ${c.name}: ok`).join("\n"),
    "",
    "Kiểm tra lại pm2 và log nếu lỗi vừa xảy ra kéo dài.",
  ].join("\n");
}

export function parseCooldownMinutes(raw: string | undefined): number {
  const n = raw == null || raw.trim() === "" ? NaN : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_WATCHDOG_COOLDOWN_MINUTES;
  return Math.min(24 * 60, Math.max(1, Math.round(n)));
}
