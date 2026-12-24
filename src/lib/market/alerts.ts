// RADAR-ALERTS: gửi alert khi có tín hiệu đủ mạnh, dedupe theo ngày.
// Hai kênh: webhook generic (Slack/Discord/bridge — JSON có `text`, shape cũ)
// và Telegram native nhiều chat/topic (RADAR-TG). Không cấu hình kênh nào =
// no-op; lỗi kênh không chặn luồng radar.

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import type { RadarRow, RadarMarketContext } from "@/lib/market/radar";
import { isBearishBias, isBullishBias } from "@/lib/market/ledger";
import type { ClusterEvent } from "@/lib/market/cluster-history";
import {
  buildClusterAlertLogRow,
  clusterAlertEventKey,
  recordClusterAlertLogs,
  type ClusterAlertLogRow,
} from "@/lib/market/cluster-alert-outcome";
import { biasDirection } from "@/lib/market/bias-state";
import type { Bias } from "@/lib/market/scoring";
import { matchCatalystsForSymbol } from "@/lib/catalyst/matching";
import { readRecentCatalystFacts } from "@/lib/catalyst/store";
import type { CatalystFact } from "@/lib/catalyst/types";
import { peekRadarRuntimeConfig, readRadarRuntimeConfig, updateRadarRuntimeConfig } from "@/lib/settings/radar-config";
import { buildSetup, type SetupLevels } from "@/lib/market/setup";
import {
  escapeTelegramHtml,
  type TelegramInlineButton,
} from "@/lib/services/alert-delivery.service";
import {
  RADAR_ALERTS_SENT_KEY,
  RADAR_CLUSTER_ALERTS_SENT_KEY,
  RADAR_STATE_ALERTS_SENT_KEY,
  drainRadarAlertOutbox,
  enqueueRadarOutbox,
  type RadarOutboxDelivery,
} from "@/lib/market/alert-outbox";
import { readActiveRadarSubscribers, type RadarSubscriber } from "@/lib/radar/subscribers";
import { safeFetch } from "@/lib/net/safe-fetch";
import { alertDeliveryPolicy, type CohortMode } from "@/lib/market/fast-lane";
import { readAlertPrecision, suppressedTelegramTiers } from "@/lib/market/alert-precision";
import {
  RADAR_TELEGRAM_TARGETS_ENV,
  parseRadarTelegramTargets,
  buildRadarTelegramTargets,
  selectRadarTelegramTargets,
  type RadarSubscriberTargetSource,
  type RadarTelegramTarget,
} from "@/lib/settings/radar-telegram-targets";

// Re-export để code/test cũ vẫn import từ `@/lib/market/alerts` như trước.
export {
  RADAR_TELEGRAM_TARGETS_ENV,
  parseRadarTelegramTargets,
  buildRadarTelegramTargets,
  selectRadarTelegramTargets,
};
export type { RadarSubscriberTargetSource, RadarTelegramTarget };

const KEY = RADAR_ALERTS_SENT_KEY;
const CLUSTER_KEY = RADAR_CLUSTER_ALERTS_SENT_KEY;
const INVALIDATION_KEY = RADAR_STATE_ALERTS_SENT_KEY;
const MAX_SENT = 200;
const KEEP_DAYS = 7;
/** Số fact tối đa kèm một alert catalyst (1–3, đủ để đọc, không thành bài báo). */
export const CATALYST_ALERT_FACT_LIMIT = 3;

export interface SentAlert {
  key: string;
  at: string;
  symbol: string;
  /** Fact dẫn dắt alert catalyst — chỉ để đọc lại lịch sử, dedupe nằm ở `key`. */
  externalId?: string;
  /** Alert cụm: leader + members để cooldown theo mức trùng thành viên. */
  leader?: string;
  members?: string[];
}

export interface AlertOptions {
  minScore: number;
  minEntryQuality: number;
  maxImpulseAgeHours: number;
  cooldownHours: number;
  /** R3: xác nhận tối thiểu cho ACTIONABLE vào Telegram; thiếu = mặc định 2. */
  minConfirmations?: number;
  /** R4: quiet window theo symbol (phút); thiếu = mặc định 60, 0 = tắt. */
  quietWindowMinutes?: number;
}

/** R3: số xác nhận mặc định để ACTIONABLE được gửi Telegram. */
export const DEFAULT_ALERT_MIN_CONFIRMATIONS = 2;
/** R4: quiet window mặc định theo symbol (phút). */
export const DEFAULT_ALERT_QUIET_WINDOW_MINUTES = 60;
/** Key app_settings lưu mốc Telegram gần nhất theo symbol, dùng chung các họ alert. */
export const RADAR_QUIET_SENT_KEY = "radar.alerts.quiet";

export function alertOptions(): AlertOptions {
  const cfg = peekRadarRuntimeConfig();
  return {
    minScore: cfg.alertMinScore,
    minEntryQuality: cfg.alertMinEntry,
    maxImpulseAgeHours: cfg.alertMaxImpulseHours,
    cooldownHours: cfg.alertCooldownHours,
    minConfirmations:
      typeof cfg.alertMinConfirmations === "number"
        ? cfg.alertMinConfirmations
        : DEFAULT_ALERT_MIN_CONFIRMATIONS,
    quietWindowMinutes:
      typeof cfg.alertQuietWindowMinutes === "number"
        ? cfg.alertQuietWindowMinutes
        : DEFAULT_ALERT_QUIET_WINDOW_MINUTES,
  };
}

/** I/O quiet window — inject để test không cần DB. */
export interface QuietDeps {
  readQuiet?: (key?: string) => Promise<SentAlert[]>;
  writeQuiet?: (sent: SentAlert[], key?: string) => Promise<void>;
}

/** Khoá quiet của symbol (row/state dùng chung). */
export function quietKeyForSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

/** Giữ mốc quiet còn trong hạn KEEP_DAYS; bỏ entry hỏng. */
export function pruneQuietEntries(entries: SentAlert[], now = Date.now()): SentAlert[] {
  const cutoff = now - KEEP_DAYS * 86_400_000;
  return entries.filter((entry) => {
    if (!entry || typeof entry.symbol !== "string" || typeof entry.at !== "string") return false;
    const at = Date.parse(entry.at);
    return Number.isFinite(at) && at >= cutoff;
  });
}

/** Symbol đang trong quiet window Telegram chưa? */
export function isSymbolQuiet(
  entries: SentAlert[],
  quietKey: string,
  now: number,
  windowMinutes: number
): boolean {
  if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) return false;
  const start = now - windowMinutes * 60_000;
  const wanted = quietKey.toUpperCase();
  return entries.some((entry) => {
    if (entry.symbol.toUpperCase() !== wanted) return false;
    const at = Date.parse(entry.at);
    return Number.isFinite(at) && at >= start && at <= now;
  });
}

export function alertKey(row: RadarRow, day: string): string {
  return `${row.symbol}|${row.bias}|${day}`;
}

// ─── RADAR-ALERT-METRICS: tier của alert ─────────────────────────────────
// Tier là dữ liệu để đo sent/failed/suppressed theo tầng, không phải if/else
// rải rác. Ngưỡng khởi điểm lấy từ kế hoạch Radar → Telegram; chỉnh sau khi có
// dữ liệu. Row đã qua ngưỡng alert chung nên tối thiểu là WATCH.
export type RadarAlertTier = "URGENT" | "ACTIONABLE" | "WATCH";

export const ALERT_TIER_URGENT = {
  minScore: 85,
  minEntryQuality: 70,
  maxImpulseAgeHours: 3,
} as const;

export const ALERT_TIER_ACTIONABLE = {
  minScore: 75,
  minEntryQuality: 50,
  maxImpulseAgeHours: 12,
} as const;

export const ALERT_TIER_WATCH_MIN_SCORE = 65;

/** URGENT cần xác nhận thêm: catalyst hoặc nằm trong cụm ≥ 3 coin. */
export function classifyAlertTier(row: RadarRow): RadarAlertTier | null {
  const impulse = row.impulseAgeHours;
  const freshEnough = (max: number) => impulse === null || impulse === undefined || impulse <= max;
  const confirmed = row.catalystTriggered === true || (row.clusterSize ?? 1) >= 3;

  if (
    row.score >= ALERT_TIER_URGENT.minScore &&
    row.entryQuality >= ALERT_TIER_URGENT.minEntryQuality &&
    freshEnough(ALERT_TIER_URGENT.maxImpulseAgeHours) &&
    confirmed
  ) {
    return "URGENT";
  }
  if (
    row.score >= ALERT_TIER_ACTIONABLE.minScore &&
    row.entryQuality >= ALERT_TIER_ACTIONABLE.minEntryQuality &&
    freshEnough(ALERT_TIER_ACTIONABLE.maxImpulseAgeHours)
  ) {
    return "ACTIONABLE";
  }
  if (row.score >= ALERT_TIER_WATCH_MIN_SCORE) return "WATCH";
  return null;
}

/**
 * Tier cho alert trạng thái (state). Không có entryQuality/impulse của tín hiệu
 * mới, nên dùng score của tín hiệu cũ:
 *  - invalidation: luôn URGENT — cảnh báo rủi ro, không bị cổng chất lượng chặn.
 *  - entry-zone/missed-entry: score ≥ 85 URGENT, ≥ 75 ACTIONABLE, còn lại (hoặc
 *    thiếu score) WATCH.
 */
export function classifyStateAlertTier(
  kind: StateAlertKind,
  score: number | null | undefined
): RadarAlertTier {
  if (kind === "invalidation") return "URGENT";
  if (typeof score === "number" && Number.isFinite(score)) {
    if (score >= ALERT_TIER_URGENT.minScore) return "URGENT";
    if (score >= ALERT_TIER_ACTIONABLE.minScore) return "ACTIONABLE";
  }
  return "WATCH";
}

/**
 * Tier cho alert cụm: cluster không có score theo row. Định nghĩa rõ:
 *  - new / leader-change: ACTIONABLE (thay đổi cấu trúc cụm).
 *  - strengthening / weakening: WATCH (cập nhật mức độ).
 */
export function classifyClusterAlertTier(event: ClusterEvent): RadarAlertTier {
  return event.type === "new" || event.type === "leader-change"
    ? "ACTIONABLE"
    : "WATCH";
}

/**
 * R3 — đếm tín hiệu xác nhận đã có sẵn trên row (chỉ đọc, không gọi mạng):
 * catalystTriggered · clusterSize ≥3 · spotLed · impulse ≤3h · không chaseRisk ·
 * funding không quá nóng (|rate| < 0.05%/8h) · thanh khoản không mỏng.
 */
export function countAlertConfirmations(row: RadarRow): number {
  let count = 0;
  if (row.catalystTriggered === true) count += 1;
  if ((row.clusterSize ?? 1) >= 3) count += 1;
  if (row.spotLed === true) count += 1;
  if (
    row.impulseAgeHours !== null &&
    row.impulseAgeHours !== undefined &&
    row.impulseAgeHours <= 3
  ) {
    count += 1;
  }
  if (row.chaseRisk === false) count += 1;
  if (
    row.fundingRate !== null &&
    row.fundingRate !== undefined &&
    Number.isFinite(row.fundingRate) &&
    Math.abs(row.fundingRate) < 0.0005
  ) {
    count += 1;
  }
  if (row.liquidityRisk === false) count += 1;
  return count;
}

/**
 * R3 — cổng chất lượng cho Telegram: URGENT đã đủ điều kiện nghiêm ngặt nên
 * miễn; các tier khác phải đạt `minConfirmations` xác nhận. Webhook không bị
 * cổng này; state invalidation luôn gửi (đường riêng).
 */
export function passesTelegramConfirmationGate(
  row: RadarRow,
  tier: RadarAlertTier | null,
  minConfirmations: number = DEFAULT_ALERT_MIN_CONFIRMATIONS
): boolean {
  if (tier === "URGENT") return true;
  if (!Number.isFinite(minConfirmations) || minConfirmations <= 0) return true;
  return countAlertConfirmations(row) >= Math.floor(minConfirmations);
}

function passesAlertThresholds(row: RadarRow, opts: AlertOptions): boolean {
  if (row.bias === "neutral") return false;
  if (!isBullishBias(row.bias) && !isBearishBias(row.bias)) return false;
  if (row.score < opts.minScore || row.entryQuality < opts.minEntryQuality) return false;
  if (row.impulseAgeHours !== null && row.impulseAgeHours !== undefined && row.impulseAgeHours > opts.maxImpulseAgeHours) {
    return false;
  }
  return true;
}

export function selectAlertRows(
  rows: RadarRow[],
  sentKeys: Set<string>,
  day: string,
  opts: AlertOptions = alertOptions()
): RadarRow[] {
  return rows.filter(
    (row) => passesAlertThresholds(row, opts) && !sentKeys.has(alertKey(row, day))
  );
}

/** RADAR-06: dedupe alert catalyst theo symbol + externalId của fact. */
export function catalystAlertKey(symbol: string, externalId: string): string {
  return `catalyst|${symbol.toUpperCase()}|${externalId}`;
}

export interface AlertCandidate {
  row: RadarRow;
  facts: CatalystFact[];
  key: string;
}

/**
 * Chọn alert kèm fact (RADAR-06). Row `catalystTriggered` + đạt ngưỡng RADAR-03
 * → gửi 1–3 fact có link và dedupe theo `symbol|externalId`; announcement được
 * sync 5 phút/lần nhưng cùng externalId chỉ báo một lần. Row không có fact khớp
 * (hoặc không trigger) quay về dedupe symbol+bias+ngày như cũ.
 *
 * Cooldown symbol vẫn áp dụng trước (hạ tầng RADAR-03), nên nhiều announcement
 * khác nhau trong cùng 6 giờ không dội alert.
 */
export function selectAlertCandidates(
  rows: RadarRow[],
  sentKeys: Set<string>,
  coolingSymbols: Set<string>,
  day: string,
  opts: AlertOptions = alertOptions(),
  factsFor: (row: RadarRow) => CatalystFact[] = () => []
): AlertCandidate[] {
  const candidates: AlertCandidate[] = [];

  for (const row of rows) {
    if (!passesAlertThresholds(row, opts)) continue;
    if (coolingSymbols.has(row.symbol)) continue;

    const facts = row.catalystTriggered
      ? factsFor(row).slice(0, CATALYST_ALERT_FACT_LIMIT)
      : [];
    const key = facts.length > 0 ? catalystAlertKey(row.symbol, facts[0].externalId) : alertKey(row, day);
    if (sentKeys.has(key)) continue;

    candidates.push({ row, facts, key });
  }

  return candidates;
}

// ─── RADAR-TG: Telegram native + nhiều chat/topic ─────────────────────────
//
// Trước đây alert Radar chỉ POST JSON tới một `alertWebhookUrl`; muốn có
// Telegram phải dựng bridge bên ngoài. Khối này nối thẳng vào adapter Telegram
// của alert-delivery (cùng `TELEGRAM_BOT_TOKEN`) nhưng cấu hình riêng, để một
// lượt alert đi đồng thời tới kênh công khai, group trả phí (topic riêng) và
// DM admin — mỗi target có label + ngưỡng score riêng.
//
// Danh sách kênh nay là một field của radar runtime config
// (`telegramTargets`, DB > env); `RADAR_TELEGRAM_TARGETS` chỉ còn là fallback.
// Alert đọc qua `peekRadarRuntimeConfig()` sau khi `dispatch*` đã await bản
// async, nên sửa kênh/topic/minScore trên Admin áp dụng ngay (cache 10 giây).
//
// Webhook cũ vẫn nhận đúng payload cũ — Telegram là kênh THÊM, không thay thế.
/** Gốc URL công khai để dựng deep link/nút; thiếu thì bỏ nút Radar. */
export const RADAR_PUBLIC_URL_ENV = "RADAR_PUBLIC_URL";

/**
 * R2 — đọc precision alert đã gửi rồi trả tập tier cần khoá Telegram. Lỗi DB
 * thì trả rỗng để không chặn nhầm alert (fail-open); các cổng tĩnh (mặc định
 * URGENT + ACTIONABLE, `tiers` của target) vẫn áp dụng.
 */
async function readTelegramSuppressedTiers(): Promise<Set<string>> {
  try {
    return suppressedTelegramTiers(await readAlertPrecision());
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không đọc được precision để siết Telegram:",
      error instanceof Error ? error.message : String(error)
    );
    return new Set();
  }
}

/** Fallback env-only; config runtime dùng `telegramTargets` trong snapshot. */
export function radarTelegramTargets(): RadarTelegramTarget[] {
  return parseRadarTelegramTargets(process.env[RADAR_TELEGRAM_TARGETS_ENV]);
}

/** Gốc URL công khai (http/https), bỏ dấu `/` cuối; thiếu/hỏng → null. */
export function radarPublicBaseUrl(): string | null {
  const raw = process.env[RADAR_PUBLIC_URL_ENV]?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : abs >= 0.01 ? 4 : 6;
  const text = value.toFixed(digits);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function signedPct(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/**
 * Setup của row: ưu tiên `row.setup` đã chấm bằng ATR 4h + preset `swing4h`
 * (cùng công thức với trang Radar/track-record). Chỉ rơi về ATR ngày khi row
 * cũ chưa có `setup`. Không dựng lại vùng entry căn giữa giá bằng preset legacy
 * nữa — vùng đó khác vùng hồi mà ledger/alert trạng thái thực sự theo dõi.
 */
export function radarSetupLevels(row: RadarRow): SetupLevels | null {
  if (row.setup) return row.setup;
  if (!row.atrPct || row.atrPct <= 0) return null;
  const atr = (row.price * row.atrPct) / 100;
  if (isBullishBias(row.bias)) return buildSetup("BULLISH", row.price, atr);
  if (isBearishBias(row.bias)) return buildSetup("BEARISH", row.price, atr);
  return null;
}

export function buildRadarAlertButtons(
  row: RadarRow,
  baseUrl: string | null = radarPublicBaseUrl()
): TelegramInlineButton[] {
  const buttons: TelegramInlineButton[] = [
    { text: "Chart Binance", url: `https://www.binance.com/en/futures/${row.pair}` },
  ];
  if (baseUrl) {
    buttons.push({ text: "Mở Radar", url: `${baseUrl}/radar?symbol=${encodeURIComponent(row.symbol)}` });
  }
  return buttons;
}

/** Hướng lệnh hiển thị trong tin Telegram; bias trung tính → không có nhãn. */
function tradeDirection(bias: Bias): { label: "LONG" | "SHORT" | null; direction: number } {
  const direction = biasDirection(bias);
  return {
    label: direction === 1 ? "LONG" : direction === -1 ? "SHORT" : null,
    direction,
  };
}

/** Dòng kế hoạch vào lệnh cho tin digest (rõ bước: vào đâu, cắt lỗ, chốt lời). */
function digestPlanHtmlLines(setup: StateAlertSetup | null | undefined): string[] {
  if (!setup) return ["• Vào lệnh: chưa có vùng entry — chỉ theo dõi."];
  const lines: string[] = [];
  if (Number.isFinite(setup.entryLow) && Number.isFinite(setup.entryHigh)) {
    lines.push(`• Vào lệnh: <b>${fmtPrice(setup.entryLow)}–${fmtPrice(setup.entryHigh)}</b>`);
  }
  const parts: string[] = [];
  if (Number.isFinite(setup.stopLoss)) parts.push(`SL <b>${fmtPrice(setup.stopLoss)}</b>`);
  if (Number.isFinite(setup.tp1)) parts.push(`TP1 <b>${fmtPrice(setup.tp1)}</b>`);
  if (Number.isFinite(setup.tp2)) parts.push(`TP2 <b>${fmtPrice(setup.tp2)}</b>`);
  if (
    setup.riskRewardRatio !== null &&
    setup.riskRewardRatio !== undefined &&
    Number.isFinite(setup.riskRewardRatio)
  ) {
    parts.push(`R:R <b>${setup.riskRewardRatio}</b>`);
  }
  if (parts.length > 0) lines.push(`• ${parts.join(" · ")}`);
  return lines;
}

/** Gợi ý hành động theo vị trí giá hiện tại so với vùng entry. */
function zoneActionHint(
  price: number,
  setup: StateAlertSetup | null | undefined,
  bias: Bias
): string | null {
  if (!setup || !Number.isFinite(price)) return null;
  if (!Number.isFinite(setup.entryLow) || !Number.isFinite(setup.entryHigh)) return null;
  const direction = biasDirection(bias);
  if (direction === 0) return null;
  const side = direction === 1 ? "LONG" : "SHORT";
  if (price >= setup.entryLow && price <= setup.entryHigh) {
    return `Giá đang trong vùng vào lệnh — có thể cân nhắc vào ${side}; đặt SL ngay khi vào lệnh.`;
  }
  if (direction === 1) {
    return price > setup.entryHigh
      ? "Giá đang trên vùng vào lệnh — chờ giá hồi về vùng, không đuổi giá."
      : "Giá đang dưới vùng vào lệnh — chờ giá quay lại vùng.";
  }
  return price < setup.entryLow
    ? "Giá đang dưới vùng vào lệnh — chờ giá hồi lên vùng, không đuổi giá."
    : "Giá đang trên vùng vào lệnh — chờ giá quay lại vùng.";
}

function vnClock(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * Tin Telegram dạng HTML: đủ để quyết định trong 30 giây — coin, vì sao, giá,
 * vùng entry + mức vô hiệu tham chiếu (owner đã cho phép), giờ UTC+7. Nút deep
 * link tách riêng ở `buildRadarAlertButtons`.
 */
export function buildRadarAlertHtml(
  row: RadarRow,
  market: RadarMarketContext,
  facts: CatalystFact[] = [],
  options: { baseUrl?: string | null; now?: Date; tier?: RadarAlertTier | null } = {}
): string {
  const esc = escapeTelegramHtml;
  const bullish = isBullishBias(row.bias);
  const direction = bullish ? "LONG watch" : "SHORT watch";
  const shown = facts.slice(0, CATALYST_ALERT_FACT_LIMIT);
  const setup = radarSetupLevels(row);
  const invalidation = row.invalidationPrice;
  const tier = options.tier !== undefined ? options.tier : classifyAlertTier(row);

  const lines: string[] = [
    `${bullish ? "🟢" : "🔴"} <b>RADAR</b> · <b>$${esc(row.symbol)}</b> · ${direction}`,
    `${esc(row.label)} · score <b>${row.score}</b>/100 · entry ${row.entryQuality}/100 · tier <b>${tier ?? "—"}</b>`,
    `Giá <b>${fmtPrice(row.price)}</b> · 24h ${signedPct(row.changePct)}${
      row.impulseAgeHours !== null && row.impulseAgeHours !== undefined
        ? ` · impulse ${row.impulseAgeHours.toFixed(1)}h`
        : ""
    }`,
  ];

  if (row.clusterLabel) {
    const role = row.clusterLeader ? " · leader" : row.clusterLaggard ? " · laggard" : "";
    lines.push(`Cluster: ${esc(row.clusterLabel)} (${row.clusterSize ?? 1} coin)${role}`);
  }
  if (row.chaseRisk) {
    lines.push("⚠️ <b>Không đuổi giá</b> — move đã quá xa điểm nổ.");
  }
  if (row.liquidityRisk) {
    lines.push("⚠️ <b>Thanh khoản mỏng</b> — setup khó khớp giá tốt.");
  }
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? signedPct(market.btcChangePct) : "—"}`
  );

  if (shown.length > 0) {
    lines.push("", "<b>Vì sao lúc này</b>");
    for (const fact of shown) {
      lines.push(`• <a href="${esc(fact.sourceUrl)}">[${esc(fact.type)}] ${esc(fact.title)}</a>`);
    }
  }

  if (setup || invalidation !== null && invalidation !== undefined) {
    lines.push("", "<b>Kế hoạch tham chiếu</b>");
    if (setup) {
      lines.push(`• Entry: ${fmtPrice(setup.entryLow)}–${fmtPrice(setup.entryHigh)}`);
      lines.push(`• SL: ${fmtPrice(setup.stopLoss)}`);
      const rr =
        setup.riskRewardRatio !== null && setup.riskRewardRatio !== undefined
          ? ` · R:R ${setup.riskRewardRatio}`
          : "";
      lines.push(`• TP1: ${fmtPrice(setup.tp1)} · TP2: ${fmtPrice(setup.tp2)}${rr}`);
    }
    if (invalidation !== null && invalidation !== undefined && Number.isFinite(invalidation)) {
      const distancePct = ((invalidation - row.price) / row.price) * 100;
      const note = row.invalidationNote ? ` · ${esc(row.invalidationNote)}` : "";
      lines.push(`• Vô hiệu: ${fmtPrice(invalidation)} (${signedPct(distancePct)})${note}`);
    }
  }

  lines.push("", `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`);
  return lines.join("\n");
}

/**
 * R5 — tin digest Telegram cho ACTIONABLE/WATCH: gộp nhiều tín hiệu thành một
 * tin gọn thay vì nhiều tin rời. URGENT vẫn gửi realtime từng tin.
 */
export interface RadarDigestItem {
  row: RadarRow;
  facts?: CatalystFact[];
  tier?: RadarAlertTier | null;
}

export function buildRadarDigestHtml(
  items: RadarDigestItem[],
  market: RadarMarketContext,
  options: { baseUrl?: string | null; now?: Date } = {}
): string {
  const esc = escapeTelegramHtml;
  const lines: string[] = [
    `📊 <b>RADAR DIGEST</b> · ${items.length} tín hiệu (ACTIONABLE/WATCH)`,
  ];
  items.forEach((item, index) => {
    const { row } = item;
    const tier = item.tier !== undefined ? item.tier : classifyAlertTier(row);
    const bullish = isBullishBias(row.bias);
    const setup = radarSetupLevels(row);
    const direction = tradeDirection(row.bias);
    if (index > 0) lines.push("");
    lines.push(
      `${index + 1}) ${bullish ? "🟢" : "🔴"} <b>$${esc(row.symbol)}</b> · ${esc(row.label)}`,
      `   Score <b>${row.score}</b>/100 · tier <b>${tier ?? "—"}</b>${
        direction.label ? ` · ${direction.label}` : ""
      }`,
      `   Giá <b>${fmtPrice(row.price)}</b> · 24h ${signedPct(row.changePct)}`
    );
    lines.push(...digestPlanHtmlLines(setup).map((line) => `   ${line}`));
    const hint = zoneActionHint(row.price, setup, row.bias);
    if (hint) lines.push(`   👉 ${hint}`);
  });
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? signedPct(market.btcChangePct) : "—"}`,
    "",
    `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`
  );
  return lines.join("\n");
}

/** Payload webhook cũ — giữ nguyên shape để tích hợp hiện có không bị phá. */
export interface RadarWebhookPayload {
  text: string;
  symbol: string;
  bias: string;
  score: number;
  price: number;
  at: string;
  url: string;
  catalyst?: true;
  facts?: Array<{ externalId: string; type: string; source: string; title: string; url: string }>;
}

export function buildRadarWebhookPayload(
  row: RadarRow,
  market: RadarMarketContext,
  facts: CatalystFact[] = [],
  at: Date = new Date()
): RadarWebhookPayload {
  return {
    text: buildRadarAlertText(row, market, facts),
    symbol: row.symbol,
    bias: row.bias,
    score: row.score,
    price: row.price,
    at: at.toISOString(),
    url: `/radar?symbol=${row.symbol}`,
    ...(facts.length > 0
      ? {
          catalyst: true as const,
          facts: facts.map((fact) => ({
            externalId: fact.externalId,
            type: fact.type,
            source: fact.source,
            title: fact.title,
            url: fact.sourceUrl,
          })),
        }
      : {}),
  };
}

/** Nội dung alert radar — kèm 1–3 fact có link khi là catalyst-driven outlier. */
export function buildRadarAlertText(
  row: RadarRow,
  market: RadarMarketContext,
  facts: CatalystFact[] = []
): string {
  const direction = isBullishBias(row.bias) ? "LONG watch" : "SHORT watch";
  const shown = facts.slice(0, CATALYST_ALERT_FACT_LIMIT);
  const headline = shown.length > 0 ? `[Radar · catalyst] ${direction} $${row.symbol}` : `[Radar] ${direction} $${row.symbol}`;

  return [
    headline,
    `${row.label} · score ${row.score}/100 · freshness ${row.entryQuality}/100`,
    `Giá ${row.price} · 24h ${row.changePct > 0 ? "+" : ""}${row.changePct.toFixed(2)}%`,
    row.impulseAgeHours !== null && row.impulseAgeHours !== undefined
      ? `Impulse ${row.impulseAgeHours.toFixed(1)}h · extension ${row.impulseExtensionAtr ?? "—"} ATR`
      : null,
    row.clusterLabel ? `Cluster: ${row.clusterLabel} (${row.clusterSize} coin)` : null,
    `Regime: ${market.regime} · BTC ${market.btcChangePct?.toFixed(2) ?? "—"}%`,
    ...(shown.length > 0
      ? [
          `Catalyst (${shown.length} fact còn trong cửa sổ):`,
          ...shown.flatMap((fact) => [`• [${fact.type}] ${fact.title}`, `  ${fact.sourceUrl}`]),
        ]
      : []),
    "Không phải khuyến nghị đầu tư.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Dedupe theo ngày + cooldown cùng symbol trong `cooldownHours` giờ. */
export function selectCooldownRows(
  rows: RadarRow[],
  sent: SentAlert[],
  day: string,
  opts: AlertOptions = alertOptions(),
  now = Date.now()
): RadarRow[] {
  const keys = new Set(sent.map((item) => item.key));
  const cooldownStart = now - opts.cooldownHours * 3_600_000;
  const cooling = new Set(
    sent
      .filter((item) => Date.parse(item.at) >= cooldownStart)
      .map((item) => item.symbol)
  );
  return selectAlertRows(rows, keys, day, opts).filter(
    (row) => !cooling.has(row.symbol)
  );
}

async function readSent(key = KEY): Promise<SentAlert[]> {
  try {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key)).limit(1);
    if (!Array.isArray(row?.value)) return [];
    return row.value.filter(
      (s): s is SentAlert =>
        Boolean(s) && typeof s === "object" && typeof (s as SentAlert).key === "string"
    );
  } catch {
    return [];
  }
}

async function writeSent(sent: SentAlert[], key = KEY): Promise<void> {
  await db
    .insert(appSettings)
    .values({ key, value: sent, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: sent, updatedAt: new Date() },
    });
}

export function clusterAlertKey(event: ClusterEvent, day: string): string {
  return `${event.side}|${event.clusterId}|${event.type}|${day}`;
}

/** Cụm nhỏ (<3 coin) hoặc biên độ nhỏ (<3%) là nhiễu, không gửi alert. */
export const CLUSTER_ALERT_MIN_SIZE = 3;
export const CLUSTER_ALERT_MIN_MOVE_PCT = 3;
/** Cooldown theo nhóm member: cụm cùng member chỉ báo một lần trong 6 giờ. */
export const CLUSTER_ALERT_COOLDOWN_HOURS = 6;
/** Mức trùng thành viên để coi là cụm lặp (0–1). */
export const CLUSTER_REPEAT_OVERLAP_THRESHOLD = 0.8;

/** Auto-tune cụm: chặn ghi config quá thường xuyên, kể cả nhiều instance. */
export const CLUSTER_AUTO_TUNE_STATE_KEY = "radar.cluster.autotune";
export const CLUSTER_AUTO_TUNE_BLOCKED_KEY = "radar.cluster.autotune.blocked";
/** Ghi nhận đề xuất bị chặn tối đa 1 lần/giờ nếu lý do và giá trị đề xuất không đổi. */
export const CLUSTER_AUTO_TUNE_BLOCKED_LOG_INTERVAL_MS = 3_600_000;
export const CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS = 2 * 3_600_000;
export const CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY = 4;
export const CLUSTER_AUTO_TUNE_MIN_PCT = 1;
export const CLUSTER_AUTO_TUNE_MAX_PCT = 10;
export const CLUSTER_AUTO_TUNE_STEP_PCT = 0.5;
export const CLUSTER_AUTO_TUNE_HIGH_CANDIDATES = 8;
export const CLUSTER_AUTO_TUNE_LOW_CANDIDATES = 2;

export interface ClusterAutoTuneState {
  lastWriteAt: number | null;
  day: string | null;
  dayCount: number;
}

export type ClusterAutoTuneBlockedReason = "interval" | "daily-cap" | "claim-rejected";

export interface ClusterAutoTuneBlocked {
  at: number;
  blockedBy: ClusterAutoTuneBlockedReason;
  current: number;
  next: number;
  candidateCount: number;
}

export function clusterAutoTuneDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Quyết định bước auto-tune và kiểm tra giới hạn ghi (thuần, test được).
 * Giới hạn: tối thiểu 2 giờ giữa hai lần ghi và tối đa 4 lần ghi/ngày.
 */
export function planClusterAutoTune(params: {
  current: number;
  candidateCount: number;
  now?: number;
  state?: Partial<ClusterAutoTuneState> | null;
}): { next: number; shouldWrite: boolean; blockedBy: "no-change" | "interval" | "daily-cap" | null } {
  const now = params.now ?? Date.now();
  const current = Number.isFinite(params.current)
    ? params.current
    : CLUSTER_ALERT_MIN_MOVE_PCT;
  let next = current;
  if (params.candidateCount > CLUSTER_AUTO_TUNE_HIGH_CANDIDATES) {
    next = Math.min(CLUSTER_AUTO_TUNE_MAX_PCT, current + CLUSTER_AUTO_TUNE_STEP_PCT);
  } else if (params.candidateCount < CLUSTER_AUTO_TUNE_LOW_CANDIDATES) {
    next = Math.max(CLUSTER_AUTO_TUNE_MIN_PCT, current - CLUSTER_AUTO_TUNE_STEP_PCT);
  }
  next = Math.round(next * 100) / 100;
  if (next === current) return { next, shouldWrite: false, blockedBy: "no-change" };

  const lastWriteAt = Number(params.state?.lastWriteAt);
  if (
    Number.isFinite(lastWriteAt) &&
    lastWriteAt > 0 &&
    now - lastWriteAt < CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS
  ) {
    return { next, shouldWrite: false, blockedBy: "interval" };
  }
  if (
    params.state?.day === clusterAutoTuneDay(now) &&
    Number(params.state?.dayCount ?? 0) >= CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY
  ) {
    return { next, shouldWrite: false, blockedBy: "daily-cap" };
  }
  return { next, shouldWrite: true, blockedBy: null };
}

function returnedRowsCount(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? rows.length : 0;
}

function resultRows(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function parseJsonValue(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Đọc trạng thái auto-tune cụm từ DB (null nếu chưa có hoặc lỗi). */
async function readClusterAutoTuneState(): Promise<ClusterAutoTuneState | null> {
  try {
    const result = await db.execute(sql`
      SELECT value FROM app_settings WHERE key = ${CLUSTER_AUTO_TUNE_STATE_KEY} LIMIT 1
    `);
    const value = parseJsonValue(resultRows(result)[0]?.value);
    if (!value) return null;
    const lastWriteAt = Number(value.lastWriteAt);
    return {
      lastWriteAt: Number.isFinite(lastWriteAt) && lastWriteAt > 0 ? lastWriteAt : null,
      day: typeof value.day === "string" ? value.day : null,
      dayCount: Math.max(0, Math.floor(Number(value.dayCount) || 0)),
    };
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không đọc được trạng thái auto-tune cụm:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}

/** Đọc đề xuất auto-tune cụm gần nhất bị chặn (cho Admin). */
export async function readClusterAutoTuneBlocked(): Promise<ClusterAutoTuneBlocked | null> {
  try {
    const result = await db.execute(sql`
      SELECT value FROM app_settings WHERE key = ${CLUSTER_AUTO_TUNE_BLOCKED_KEY} LIMIT 1
    `);
    const value = parseJsonValue(resultRows(result)[0]?.value);
    if (!value) return null;
    const at = Number(value.at);
    const blockedBy = String(value.blockedBy ?? "");
    if (
      !Number.isFinite(at) ||
      at <= 0 ||
      (blockedBy !== "interval" && blockedBy !== "daily-cap" && blockedBy !== "claim-rejected")
    ) {
      return null;
    }
    return {
      at,
      blockedBy,
      current: Number(value.current),
      next: Number(value.next),
      candidateCount: Number(value.candidateCount),
    };
  } catch {
    return null;
  }
}

/**
 * Ghi nhận một đề xuất auto-tune bị giới hạn tần suất để Admin thấy. Có chèn
 * throttled 1 giờ nếu lý do/giá trị đề xuất không đổi, nên không thành ghi DB
 * mỗi lượt cohort.
 */
async function recordClusterAutoTuneBlocked(entry: ClusterAutoTuneBlocked): Promise<void> {
  try {
    const payload = JSON.stringify(entry);
    await db.execute(sql`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (${CLUSTER_AUTO_TUNE_BLOCKED_KEY}, ${payload}::jsonb, now())
      ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value, updated_at = now()
      WHERE COALESCE((app_settings.value->>'at')::bigint, 0) <= ${entry.at - CLUSTER_AUTO_TUNE_BLOCKED_LOG_INTERVAL_MS}
        OR app_settings.value->>'blockedBy' <> ${entry.blockedBy}
        OR COALESCE((app_settings.value->>'next')::double precision, -1) <> ${entry.next}
    `);
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không ghi được đề xuất auto-tune cụm bị chặn:",
      error instanceof Error ? error.message : String(error)
    );
  }
}

/**
 * Giành suất ghi auto-tune bằng một câu SQL nguyên tử (DB là nguồn chặn
 * chính, nên restart/multi-instance không thể ghi vượt giới hạn).
 */
async function claimClusterAutoTuneWrite(now: number, next: number): Promise<boolean> {
  try {
    const day = clusterAutoTuneDay(now);
    const result = await db.execute(sql`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (
        ${CLUSTER_AUTO_TUNE_STATE_KEY},
        jsonb_build_object(
          'lastWriteAt', ${now}::bigint,
          'day', ${day},
          'dayCount', 1,
          'value', ${next}::double precision
        ),
        now()
      )
      ON CONFLICT (key) DO UPDATE
      SET value = jsonb_build_object(
            'lastWriteAt', ${now}::bigint,
            'day', ${day},
            'dayCount', CASE WHEN app_settings.value->>'day' = ${day}
                             THEN COALESCE((app_settings.value->>'dayCount')::int, 0) + 1
                             ELSE 1 END,
            'value', ${next}::double precision
          ),
          updated_at = now()
      WHERE COALESCE((app_settings.value->>'lastWriteAt')::bigint, 0) <= ${now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS}
        AND (
          COALESCE(app_settings.value->>'day', '') <> ${day}
          OR COALESCE((app_settings.value->>'dayCount')::int, 0) < ${CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY}
        )
      RETURNING key
    `);
    return returnedRowsCount(result) > 0;
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không giành được suất auto-tune cụm:",
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
}

export function clusterAlertMinSize(): number {
  const value = peekRadarRuntimeConfig().alertClusterMinSize;
  return Number.isFinite(value) && value >= 3 ? Math.floor(value) : CLUSTER_ALERT_MIN_SIZE;
}

export function clusterAlertMinMovePct(): number {
  const value = peekRadarRuntimeConfig().alertClusterMinMovePct;
  return Number.isFinite(value) && value >= 0 ? value : CLUSTER_ALERT_MIN_MOVE_PCT;
}

export function isClusterAlertWorthwhile(event: ClusterEvent): boolean {
  return (
    event.size >= clusterAlertMinSize() &&
    Math.abs(event.avgChangePct) >= clusterAlertMinMovePct()
  );
}

/** Khoá nhận diện cụm theo tập member (bất kể clusterId đổi khi member đổi nhẹ). */
export function clusterMemberKey(event: ClusterEvent): string {
  const members = [...event.members].map((m) => m.toUpperCase()).sort();
  return `${event.side}|${members.length > 0 ? members.join(",") : event.clusterId}`;
}

/** Khoá member không phụ thuộc side — dùng bỏ cụm trùng giữa gainer/loser/unusual. */
export function clusterMemberSetKey(event: ClusterEvent): string {
  const members = [...event.members].map((m) => m.toUpperCase()).sort();
  return members.length > 0 ? members.join(",") : event.clusterId;
}

/** Điểm mạnh tương đối của cụm: biên độ × số coin. */
export function clusterEventStrength(event: ClusterEvent): number {
  return Math.abs(event.avgChangePct) * Math.max(1, event.size);
}

/**
 * Bỏ cụm trùng giữa các side: cùng loại sự kiện + cùng tập member thì chỉ giữ
 * cụm mạnh nhất. Giữ thứ tự lần xuất hiện đầu.
 */
export function dedupeClusterEvents(events: ClusterEvent[]): ClusterEvent[] {
  const indexByKey = new Map<string, number>();
  const out: ClusterEvent[] = [];
  for (const event of events) {
    const key = `${event.type}|${clusterMemberSetKey(event)}`;
    const at = indexByKey.get(key);
    if (at === undefined) {
      indexByKey.set(key, out.length);
      out.push(event);
    } else if (clusterEventStrength(event) > clusterEventStrength(out[at])) {
      out[at] = event;
    }
  }
  return out;
}

/** Mỗi side chỉ đưa cụm mạnh nhất vào Telegram; cụm yếu hơn vẫn đi webhook. */
export function selectClusterTelegramEvents(events: ClusterEvent[]): ClusterEvent[] {
  const bestBySide = new Map<string, ClusterEvent>();
  for (const event of events) {
    const current = bestBySide.get(event.side);
    if (!current || clusterEventStrength(event) > clusterEventStrength(current)) {
      bestBySide.set(event.side, event);
    }
  }
  const chosen = new Set(bestBySide.values());
  return events.filter((event) => chosen.has(event));
}

export function selectClusterAlertEvents(
  events: ClusterEvent[],
  sentKeys: Set<string>,
  day: string
): ClusterEvent[] {
  return dedupeClusterEvents(events.filter(isClusterAlertWorthwhile)).filter(
    (event) => !sentKeys.has(clusterAlertKey(event, day))
  );
}

/** Cooldown theo member: trùng leader hoặc trùng ≥50% member (Jaccard). */
export const CLUSTER_ALERT_OVERLAP_THRESHOLD = 0.5;

function sentClusterMembers(entry: SentAlert): string[] {
  if (Array.isArray(entry.members) && entry.members.length > 0) {
    return entry.members.map((member) => String(member).toUpperCase());
  }
  const parts = String(entry.symbol ?? "").split("|");
  if (parts.length < 2) return [];
  return parts
    .slice(1)
    .join("|")
    .split(",")
    .map((member) => member.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * Cụm "new" cùng clusterId hoặc cùng tập member đã báo trong 7 ngày thì bỏ.
 * Cluster có thể biến mất rồi xuất hiện lại khi universe xoay vòng (ví dụ
 * cluster-mixed-12toaw0), nên dedupe theo ngày là không đủ.
 */
export function isClusterRepeatAlert(
  event: ClusterEvent,
  sent: SentAlert[],
  since: number,
  now: number = Date.now()
): boolean {
  if (event.type !== "new" && event.type !== "leader-change") return false;
  const members = new Set(event.members.map((member) => member.toUpperCase()));
  for (const entry of sent) {
    const at = Date.parse(entry.at);
    if (!Number.isFinite(at) || at < since || at > now) continue;
    const keyClusterId = String(entry.key ?? "").split("|")[1];
    if (keyClusterId === event.clusterId || entry.symbol === event.clusterId) return true;
    const previous = sentClusterMembers(entry);
    if (members.size === 0 || previous.length === 0) continue;
    const overlap = previous.filter((member) => members.has(member)).length;
    const union = new Set([...members, ...previous]).size;
    if (union > 0 && overlap / union >= CLUSTER_REPEAT_OVERLAP_THRESHOLD) return true;
  }
  return false;
}

export function isClusterCooling(
  event: ClusterEvent,
  sent: SentAlert[],
  cooldownStart: number,
  now: number = Date.now()
): boolean {
  const members = event.members.map((member) => member.toUpperCase());
  const memberSet = new Set(members);
  const memberKey = clusterMemberKey(event);
  for (const entry of sent) {
    const at = Date.parse(entry.at);
    if (!Number.isFinite(at) || at < cooldownStart || at > now) continue;
    if (entry.symbol === memberKey) return true;
    if (
      event.leader &&
      entry.leader &&
      event.leader.toUpperCase() === entry.leader.toUpperCase()
    ) {
      return true;
    }
    const previous = sentClusterMembers(entry);
    if (previous.length === 0 || members.length === 0) continue;
    const overlap = previous.filter((member) => memberSet.has(member)).length;
    const union = new Set([...members, ...previous]).size;
    if (union > 0 && overlap / union >= CLUSTER_ALERT_OVERLAP_THRESHOLD) return true;
  }
  return false;
}

/**
 * Gửi webhook cho các row đủ mạnh. Trả số alert đã gửi.
 * Lỗi webhook/DB đều bị nuốt để không ảnh hưởng radar.
 */
export async function dispatchRadarAlerts(
  rows: RadarRow[],
  market: RadarMarketContext,
  options: {
    /** `radar_bias_log.id` theo symbol — gắn vào alert để đo outcome sau 1h/4h/24h. */
    biasLogIds?: Map<string, number>;
    /** RADAR-TG P3: `fast` chỉ gửi tier URGENT (xem alertDeliveryPolicy). */
    lane?: CohortMode;
    /** R4: I/O quiet window — inject để test. */
    quiet?: QuietDeps;
  } = {}
): Promise<number> {
  if (process.env.NODE_ENV === "test" || process.env.RADAR_DEMO === "1") return 0;
  await readRadarRuntimeConfig();
  const runtime = peekRadarRuntimeConfig();
  const url = runtime.alertWebhookUrl;
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  // DB > env: danh sách kênh/topic/minScore nằm trong snapshot runtime.
  const staticTargets = runtime.telegramTargets;
  // RADAR-TG P4: chat/group tự đăng ký qua /start cũng là kênh đích. Lỗi DB
  // chỉ bỏ subscriber lượt này, alert tĩnh vẫn chạy.
  let subscribers: RadarSubscriber[] = [];
  if (botToken) {
    try {
      subscribers = await readActiveRadarSubscribers();
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không đọc được radar_subscribers:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  const targets = buildRadarTelegramTargets(staticTargets, subscribers);
  const canTelegram = Boolean(botToken) && targets.length > 0;
  const baseUrl = radarPublicBaseUrl();
  if (!url && !canTelegram) return 0;

  const day = new Date().toISOString().slice(0, 10);
  const sent = await readSent();
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const kept = sent.filter((s) => {
    const at = new Date(s.at).getTime();
    return Number.isFinite(at) && at >= cutoff;
  });
  const opts = alertOptions();
  const keys = new Set(kept.map((s) => s.key));
  const cooldownStart = Date.now() - opts.cooldownHours * 3_600_000;
  const cooling = new Set(
    kept.filter((s) => Date.parse(s.at) >= cooldownStart).map((s) => s.symbol)
  );

  // Fact đã sync sẵn trong catalyst_events — alert không gọi mạng, chỉ đọc DB.
  // Cửa sổ matching rộng nhất là 168h nên đọc 8 ngày; match lại tại `now`.
  const factsBySymbol = new Map<string, CatalystFact[]>();
  const catalyticRows = rows.filter((row) => row.catalystTriggered);
  if (catalyticRows.length > 0) {
    try {
      const facts = await readRecentCatalystFacts({ sinceDays: 8, limit: 500 });
      for (const row of catalyticRows) {
        if (factsBySymbol.has(row.symbol)) continue;
        factsBySymbol.set(
          row.symbol,
          matchCatalystsForSymbol(row.symbol, facts, Date.now(), CATALYST_ALERT_FACT_LIMIT)
        );
      }
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không đọc được catalyst facts:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  const candidates = selectAlertCandidates(rows, keys, cooling, day, opts, (row) =>
    factsBySymbol.get(row.symbol) ?? []
  ).filter((candidate) => !isMuted(candidate.row.symbol));
  if (candidates.length === 0 || inQuietHours()) return 0;
  const suppressedTiers = canTelegram ? await readTelegramSuppressedTiers() : new Set<string>();

  // RADAR-TG P2: dựng delivery rồi GHI OUTBOX trước khi gửi. Lỗi kênh tạm thời
  // để lại dòng PENDING cho job drain retry thay vì mất alert.
  const queuedAt = new Date();
  const quietNow = queuedAt.getTime();
  const quietWindow = opts.quietWindowMinutes ?? DEFAULT_ALERT_QUIET_WINDOW_MINUTES;
  const quietReader = options.quiet?.readQuiet ?? readSent;
  const quietWriter = options.quiet?.writeQuiet ?? writeSent;
  // R4: mốc Telegram gần nhất theo symbol, dùng chung với alert trạng thái.
  const quietEntries =
    canTelegram && quietWindow > 0
      ? pruneQuietEntries(await quietReader(RADAR_QUIET_SENT_KEY), quietNow)
      : [];

  // R5: khi bật digest, URGENT vẫn realtime từng tin; ACTIONABLE/WATCH gộp
  // vào một tin digest mỗi target (webhook giữ digest riêng như cũ).
  // Fast lane chỉ gửi URGENT nên không bao giờ dựng digest.
  const digestEnabled =
    process.env.RADAR_ALERT_DIGEST === "1" && (options.lane ?? "full") === "full";
  const realtimeCandidates = digestEnabled
    ? candidates.filter((candidate) => classifyAlertTier(candidate.row) === "URGENT")
    : candidates;
  const digestCandidates = digestEnabled
    ? candidates.filter((candidate) => classifyAlertTier(candidate.row) !== "URGENT")
    : [];

  const deliveries: RadarOutboxDelivery[] = [];
  /** Dedupe cả tin bị quiet window bỏ để cohort sau không gửi bù tin cũ. */
  const handledKeys = new Set<string>();
  const quietToRecord = new Set<string>();

  for (const candidate of realtimeCandidates) {
    const { row, facts, key } = candidate;
    const forCandidate: RadarOutboxDelivery[] = [];
    const tier = classifyAlertTier(row);
    const biasLogId = options.biasLogIds?.get(row.symbol) ?? null;
    // RADAR-TG P3: tier quyết định kênh + nhịp (URGENT vào fast lane,
    // ACTIONABLE/WATCH chỉ cohort đầy đủ).
    const policy = alertDeliveryPolicy(tier, options.lane ?? "full");

    // Kênh cũ: webhook generic, payload giữ nguyên shape.
    if (url && policy.webhook) {
      forCandidate.push({
        alertKey: key,
        channel: "webhook",
        targetKey: "webhook",
        tier,
        biasLogId,
        payload: buildRadarWebhookPayload(row, market, facts, queuedAt) as unknown as Record<
          string,
          unknown
        >,
      });
    }

    // Telegram native: fan-out tới từng chat/topic đã cấu hình. Mỗi target có
    // thể siết ngưỡng score riêng (kênh công khai chặt hơn DM admin). R3:
    // ACTIONABLE còn phải qua cổng xác nhận đa yếu tố. R4: symbol vừa có tin
    // Telegram trong quiet window thì bỏ nhánh Telegram lượt này.
    const telegramGate =
      canTelegram &&
      policy.telegram &&
      passesTelegramConfirmationGate(
        row,
        tier,
        opts.minConfirmations ?? DEFAULT_ALERT_MIN_CONFIRMATIONS
      );
    const quietKey = quietKeyForSymbol(row.symbol);
    const quietActive = telegramGate && isSymbolQuiet(quietEntries, quietKey, quietNow, quietWindow);
    if (telegramGate && !quietActive) {
      const eligible = selectRadarTelegramTargets(targets, row.score, {
        tier: tier ?? undefined,
        suppressedTiers,
      });
      if (eligible.length > 0) {
        const html = buildRadarAlertHtml(row, market, facts, { baseUrl, now: queuedAt, tier });
        const buttons = buildRadarAlertButtons(row, baseUrl);
        for (const target of eligible) {
          forCandidate.push({
            alertKey: key,
            channel: "telegram",
            targetKey: `telegram:${target.chatId}:${target.threadId ?? ""}`,
            tier,
            biasLogId,
            payload: {
              html,
              buttons,
              chatId: target.chatId,
              ...(target.threadId ? { threadId: target.threadId } : {}),
            },
          });
        }
        quietToRecord.add(quietKey);
      }
    }

    if (forCandidate.length === 0) {
      // Telegram bị quiet chặn và không có kênh nào khác → bỏ hẳn tin này
      // (đánh dấu dedupe để lượt sau không gửi bù tin đã cũ).
      if (quietActive) handledKeys.add(key);
      continue;
    }
    deliveries.push(...forCandidate);
    handledKeys.add(key);
  }

  if (digestCandidates.length > 0) {
    const digestHandled = new Set<string>();

    // Webhook digest (giữ payload cũ) cho các tín hiệu không phải URGENT.
    if (url) {
      const texts = digestCandidates.map(({ row, facts }) => buildRadarAlertText(row, market, facts));
      try {
        const response = await safeFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text: `[Radar] ${digestCandidates.length} tín hiệu mới\n\n${texts.join("\n\n---\n\n")}`,
            digest: true,
            count: digestCandidates.length,
            at: queuedAt.toISOString(),
            url: "/radar",
          }),
          signal: AbortSignal.timeout(8_000),
        });
        if (response.ok) {
          for (const { key } of digestCandidates) digestHandled.add(key);
        }
      } catch (error) {
        console.warn(
          "[RADAR-ALERT] Webhook digest lỗi:",
          error instanceof Error ? error.message : String(error)
        );
      }
    }

    // Telegram digest: một tin gộp cho mỗi target, gồm các tín hiệu đủ cổng
    // tier/precision/xác nhận và không nằm trong quiet window.
    if (canTelegram) {
      const groups = new Map<string, { target: RadarTelegramTarget; items: AlertCandidate[] }>();
      for (const candidate of digestCandidates) {
        const { row } = candidate;
        const tier = classifyAlertTier(row);
        if (
          !passesTelegramConfirmationGate(
            row,
            tier,
            opts.minConfirmations ?? DEFAULT_ALERT_MIN_CONFIRMATIONS
          )
        ) {
          continue;
        }
        if (
          isSymbolQuiet(quietEntries, quietKeyForSymbol(row.symbol), quietNow, quietWindow)
        ) {
          if (!url) digestHandled.add(candidate.key);
          continue;
        }
        const eligible = selectRadarTelegramTargets(targets, row.score, {
          tier: tier ?? undefined,
          suppressedTiers,
        });
        for (const target of eligible) {
          const targetKey = `telegram:${target.chatId}:${target.threadId ?? ""}`;
          const group = groups.get(targetKey) ?? { target, items: [] };
          group.items.push(candidate);
          groups.set(targetKey, group);
        }
      }
      const digestStamp = queuedAt.toISOString().slice(0, 16);
      for (const [targetKey, group] of groups) {
        const tiers = group.items.map((item) => classifyAlertTier(item.row));
        const digestTier: RadarAlertTier | null = tiers.includes("ACTIONABLE")
          ? "ACTIONABLE"
          : tiers.every((tier) => !tier)
            ? null
            : "WATCH";
        const html = buildRadarDigestHtml(
          group.items.map((item) => ({ row: item.row, facts: item.facts })),
          market,
          { baseUrl, now: queuedAt }
        );
        const buttons: TelegramInlineButton[] = baseUrl
          ? [{ text: "Mở Radar", url: `${baseUrl}/radar` }]
          : [];
        deliveries.push({
          alertKey: `digest|${digestStamp}|${targetKey}`,
          channel: "telegram",
          targetKey,
          tier: digestTier,
          biasLogId: null,
          payload: {
            html,
            buttons,
            chatId: group.target.chatId,
            ...(group.target.threadId ? { threadId: group.target.threadId } : {}),
          },
        });
        for (const item of group.items) {
          digestHandled.add(item.key);
          quietToRecord.add(quietKeyForSymbol(item.row.symbol));
        }
      }
    }
    for (const key of digestHandled) handledKeys.add(key);
  }

  if (deliveries.length > 0) {
    try {
      const inserted = await enqueueRadarOutbox(deliveries, queuedAt.getTime());
      if (inserted === 0) return 0;
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không ghi được outbox:",
        error instanceof Error ? error.message : String(error)
      );
      return 0;
    }
  } else if (handledKeys.size === 0) {
    return 0;
  }

  // Dedupe chỉ ghi sau khi outbox đã có dòng (hoặc tin bị quiet bỏ): lượt
  // cohort sau không tạo trùng, còn retry thì do outbox tự lo.
  for (const candidate of candidates) {
    if (!handledKeys.has(candidate.key)) continue;
    kept.push({
      key: candidate.key,
      at: queuedAt.toISOString(),
      symbol: candidate.row.symbol,
      ...(candidate.facts.length > 0 ? { externalId: candidate.facts[0].externalId } : {}),
    });
  }
  try {
    await writeSent(kept.slice(-MAX_SENT));
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không lưu được sent:",
      error instanceof Error ? error.message : String(error)
    );
  }
  if (quietToRecord.size > 0) {
    const additions: SentAlert[] = [...quietToRecord].map((symbol) => ({
      key: `quiet|${symbol}`,
      at: queuedAt.toISOString(),
      symbol,
    }));
    try {
      await quietWriter([...quietEntries, ...additions].slice(-MAX_SENT), RADAR_QUIET_SENT_KEY);
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không lưu được quiet window:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  if (deliveries.length === 0) return 0;

  // Drain ngay trong lượt cohort để alert thường vẫn đi tức thì; lỗi tạm thời
  // để lại PENDING cho job `radar_alert_outbox` (1 phút/lần) retry.
  const drained = await drainRadarAlertOutbox().catch((error) => {
    console.warn(
      "[RADAR-ALERT] Drain outbox lỗi:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  });
  return drained?.sent ?? 0;
}

/** Setup đã ghi cùng tín hiệu cũ; ledger cũ không lưu R:R nên field đó tuỳ chọn. */
export type StateAlertSetup = Omit<SetupLevels, "riskRewardRatio"> & {
  riskRewardRatio?: number | null;
};

export interface StateAlertInput {
  symbol: string;
  side: string;
  /** Nhãn của tín hiệu cũ (không phải nhãn vừa chấm). */
  bias: Bias;
  /** Giá hiện tại của row vừa chấm. */
  price: number;
  invalidationPrice: number | null;
  invalidationNote?: string | null;
  /** Setup đã ghi cùng tín hiệu cũ (swing4h: entry hồi + SL/TP1/TP2/R:R). */
  setup?: StateAlertSetup | null;
  /** Score của tín hiệu cũ — dùng siết target Telegram có `minScore` riêng. */
  score?: number | null;
  /** Thời điểm ghi của tín hiệu — một phần của khoá dedupe. */
  prevAt: string;
}

export type StateAlertKind = "invalidation" | "entry-zone" | "missed-entry";

export function stateAlertKey(input: StateAlertInput, kind: StateAlertKind): string {
  return `state|${kind}|${input.symbol}|${input.side}|${input.prevAt}`;
}

/** Nhãn đã bị giá vượt qua mốc vô hiệu chưa. */
export function isInvalidated(input: StateAlertInput): boolean {
  const level = input.invalidationPrice;
  if (level === null || !Number.isFinite(level) || !Number.isFinite(input.price)) return false;
  const direction = biasDirection(input.bias);
  if (direction === 1) return input.price <= level;
  if (direction === -1) return input.price >= level;
  return false;
}

/**
 * Trạng thái vùng entry của tín hiệu cũ: giá đã vào vùng (có thể khớp), đã bỏ
 * lỡ (đi quá 1% ra ngoài), hoặc còn chờ (null — không báo để tránh nhiễu).
 */
export function entryZoneState(
  input: StateAlertInput
): "in-zone" | "missed" | null {
  if (!input.setup) return null;
  const direction = biasDirection(input.bias);
  if (direction === 0) return null;
  const { entryLow, entryHigh } = input.setup;
  if (!Number.isFinite(entryLow) || !Number.isFinite(entryHigh)) return null;
  if (input.price >= entryLow && input.price <= entryHigh) return "in-zone";
  if (direction === 1 && input.price > entryHigh * 1.01) return "missed";
  if (direction === -1 && input.price < entryLow * 0.99) return "missed";
  return null;
}

export interface SelectedStateAlert {
  input: StateAlertInput;
  kind: StateAlertKind;
}

/** Chọn cảnh báo trạng thái chưa gửi cho đúng lần ghi đó. */
export function selectStateAlerts(
  inputs: StateAlertInput[],
  sentKeys: Set<string>
): SelectedStateAlert[] {
  const selected: SelectedStateAlert[] = [];
  for (const input of inputs) {
    if (isInvalidated(input)) {
      if (!sentKeys.has(stateAlertKey(input, "invalidation"))) {
        selected.push({ input, kind: "invalidation" });
      }
      continue;
    }
    const zone = entryZoneState(input);
    const kind: StateAlertKind | null =
      zone === "in-zone" ? "entry-zone" : zone === "missed" ? "missed-entry" : null;
    if (kind && !sentKeys.has(stateAlertKey(input, kind))) {
      selected.push({ input, kind });
    }
  }
  return selected;
}

function setupPlanParts(setup: StateAlertSetup | null | undefined): string[] {
  if (!setup) return [];
  const parts: string[] = [];
  if (Number.isFinite(setup.entryLow) && Number.isFinite(setup.entryHigh)) {
    parts.push(`Entry ${fmtPrice(setup.entryLow)}–${fmtPrice(setup.entryHigh)}`);
  }
  if (Number.isFinite(setup.stopLoss)) parts.push(`SL ${fmtPrice(setup.stopLoss)}`);
  if (Number.isFinite(setup.tp1)) parts.push(`TP1 ${fmtPrice(setup.tp1)}`);
  if (Number.isFinite(setup.tp2)) parts.push(`TP2 ${fmtPrice(setup.tp2)}`);
  if (
    setup.riskRewardRatio !== null &&
    setup.riskRewardRatio !== undefined &&
    Number.isFinite(setup.riskRewardRatio)
  ) {
    parts.push(`R:R ${setup.riskRewardRatio}`);
  }
  return parts;
}

function setupPlanHtmlLines(setup: StateAlertSetup | null | undefined): string[] {
  if (!setup) return [];
  const lines: string[] = [];
  if (Number.isFinite(setup.entryLow) && Number.isFinite(setup.entryHigh)) {
    lines.push(`• Entry: ${fmtPrice(setup.entryLow)}–${fmtPrice(setup.entryHigh)}`);
  }
  if (Number.isFinite(setup.stopLoss)) {
    lines.push(`• SL: ${fmtPrice(setup.stopLoss)}`);
  }
  const tp1 = Number.isFinite(setup.tp1) ? fmtPrice(setup.tp1) : "—";
  const tp2 = Number.isFinite(setup.tp2) ? fmtPrice(setup.tp2) : "—";
  const rr =
    setup.riskRewardRatio !== null &&
    setup.riskRewardRatio !== undefined &&
    Number.isFinite(setup.riskRewardRatio)
      ? ` · R:R ${setup.riskRewardRatio}`
      : "";
  if (Number.isFinite(setup.tp1) || Number.isFinite(setup.tp2)) {
    lines.push(`• TP1: ${tp1} · TP2: ${tp2}${rr}`);
  } else if (rr) {
    lines.push(`• R:R ${setup.riskRewardRatio}`);
  }
  return lines;
}

function stateAlertText(
  input: StateAlertInput,
  kind: StateAlertKind,
  market: RadarMarketContext
): string {
  const headline =
    kind === "invalidation"
      ? `[Radar] Nhãn vô hiệu: $${input.symbol} (${input.side})`
      : kind === "entry-zone"
        ? `[Radar] Giá vào vùng entry: $${input.symbol} (${input.side})`
        : `[Radar] Bỏ lỡ vùng entry: $${input.symbol} (${input.side})`;
  const detail =
    kind === "invalidation"
      ? `Nhãn ${input.bias} không còn đúng — giá ${fmtPrice(input.price)} đã vượt mốc vô hiệu ${input.invalidationPrice === null ? "—" : fmtPrice(input.invalidationPrice)}.`
      : kind === "entry-zone"
        ? `Giá ${fmtPrice(input.price)} đã vào vùng ${input.setup ? fmtPrice(input.setup.entryLow) : "—"}–${input.setup ? fmtPrice(input.setup.entryHigh) : "—"} của tín hiệu ${input.bias}.`
        : `Giá ${fmtPrice(input.price)} đã đi quá vùng entry ${input.setup ? fmtPrice(input.setup.entryLow) : "—"}–${input.setup ? fmtPrice(input.setup.entryHigh) : "—"} — đừng đuổi.`;
  const plan = setupPlanParts(input.setup);
  return [
    headline,
    detail,
    plan.length > 0 ? `Kế hoạch: ${plan.join(" · ")}` : null,
    input.invalidationNote ? `Điều kiện vô hiệu: ${input.invalidationNote}.` : null,
    `Regime: ${market.regime} · BTC ${market.btcChangePct?.toFixed(2) ?? "—"}%`,
    "Không phải khuyến nghị đầu tư.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Nút cho alert trạng thái: chart Binance + deep link Radar của đúng symbol. */
export function buildStateAlertButtons(
  input: StateAlertInput,
  baseUrl: string | null = radarPublicBaseUrl()
): TelegramInlineButton[] {
  const pair = `${input.symbol.toUpperCase()}USDT`;
  const buttons: TelegramInlineButton[] = [
    { text: "Chart Binance", url: `https://www.binance.com/en/futures/${encodeURIComponent(pair)}` },
  ];
  if (baseUrl) {
    buttons.push({ text: "Mở Radar", url: `${baseUrl}/radar?symbol=${encodeURIComponent(input.symbol)}` });
  }
  return buttons;
}

/** Tin Telegram HTML cho alert trạng thái — đủ để quyết định, gồm plan swing4h. */
export function buildStateAlertHtml(
  input: StateAlertInput,
  kind: StateAlertKind,
  market: RadarMarketContext,
  options: { baseUrl?: string | null; now?: Date } = {}
): string {
  const esc = escapeTelegramHtml;
  const headline =
    kind === "invalidation"
      ? "⚠️ <b>RADAR STATE</b> · Nhãn vô hiệu"
      : kind === "entry-zone"
        ? "🎯 <b>RADAR STATE</b> · Giá vào vùng entry"
        : "⏭️ <b>RADAR STATE</b> · Bỏ lỡ vùng entry";
  const price = fmtPrice(input.price);
  const setup = input.setup ?? null;
  const entryLow = setup ? fmtPrice(setup.entryLow) : "—";
  const entryHigh = setup ? fmtPrice(setup.entryHigh) : "—";
  const detail =
    kind === "invalidation"
      ? `Nhãn <b>${esc(input.bias)}</b> không còn đúng — giá <b>${price}</b> đã vượt mốc vô hiệu <b>${input.invalidationPrice === null ? "—" : fmtPrice(input.invalidationPrice)}</b>.`
      : kind === "entry-zone"
        ? `Giá <b>${price}</b> đã vào vùng <b>${entryLow}–${entryHigh}</b> của tín hiệu <b>${esc(input.bias)}</b>.`
        : `Giá <b>${price}</b> đã đi quá vùng entry <b>${entryLow}–${entryHigh}</b> — đừng đuổi.`;

  const lines: string[] = [
    headline,
    `<b>$${esc(input.symbol)}</b> · ${esc(input.side)} · tín hiệu ${esc(input.bias)}`,
    detail,
  ];
  if (input.invalidationNote) {
    lines.push(`Điều kiện vô hiệu: ${esc(input.invalidationNote)}`);
  }
  const planLines = setupPlanHtmlLines(setup);
  if (planLines.length > 0) {
    lines.push("", "<b>Kế hoạch tham chiếu</b>", ...planLines);
  }
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? signedPct(market.btcChangePct) : "—"}`,
    "",
    `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`
  );
  return lines.join("\n");
}

/** Tiền tố alertKey của tin state gộp vùng entry/bỏ lỡ entry. */
export const STATE_DIGEST_ALERT_PREFIX = "state-digest|";

/** Tin Telegram gộp entry-zone/missed-entry; invalidation vẫn gửi riêng ngay. */
export function buildStateDigestHtml(
  items: SelectedStateAlert[],
  market: RadarMarketContext,
  options: { baseUrl?: string | null; now?: Date } = {}
): string {
  const esc = escapeTelegramHtml;
  const lines: string[] = [
    `🔔 <b>RADAR STATE</b> · ${items.length} cập nhật vùng entry`,
  ];
  items.forEach(({ input, kind }, index) => {
    const setup = input.setup ?? null;
    const direction = tradeDirection(input.bias);
    const label = kind === "entry-zone" ? "Giá vào vùng entry" : "Bỏ lỡ vùng entry";
    const icon = kind === "entry-zone" ? "🎯" : "⏭️";
    if (index > 0) lines.push("");
    lines.push(
      `${index + 1}) ${icon} <b>$${esc(input.symbol)}</b> · ${label} · tín hiệu ${esc(input.bias)}${
        direction.label ? ` · ${direction.label}` : ""
      }`,
      `   Giá hiện tại <b>${fmtPrice(input.price)}</b>`
    );
    lines.push(...digestPlanHtmlLines(setup).map((line) => `   ${line}`));
    lines.push(
      kind === "entry-zone"
        ? "   👉 Giá đã vào vùng — có thể vào lệnh theo kế hoạch; chờ nến xác nhận và đặt SL ngay."
        : "   👉 Giá đã đi quá vùng — không đuổi giá. Chờ tín hiệu mới."
    );
  });
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? signedPct(market.btcChangePct) : "—"}`,
    "",
    `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`
  );
  return lines.join("\n");
}

/** Muted symbols qua `RADAR_ALERT_MUTED=BTC,ETH` — tắt alert cho coin ồn. */
function isMuted(symbol: string): boolean {
  const list = (process.env.RADAR_ALERT_MUTED ?? "")
    .split(",")
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  return list.includes(symbol.toUpperCase());
}

/** Quiet hours qua `RADAR_ALERT_QUIET_UTC=22-7` (có thể qua đêm). */
function inQuietHours(now = new Date()): boolean {
  const raw = process.env.RADAR_ALERT_QUIET_UTC?.trim();
  if (!raw) return false;
  const [startRaw, endRaw] = raw.split("-");
  const start = Number(startRaw);
  const end = Number(endRaw);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const hour = now.getUTCHours();
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** I/O của `dispatchStateAlerts` — inject để test không cần DB/outbox thật. */
export interface StateAlertDeps extends QuietDeps {
  readSent: (key?: string) => Promise<SentAlert[]>;
  writeSent: (sent: SentAlert[], key?: string) => Promise<void>;
  enqueue: typeof enqueueRadarOutbox;
  drain: typeof drainRadarAlertOutbox;
}

/**
 * Gửi cảnh báo trạng thái (vô hiệu / vào vùng entry / bỏ lỡ entry) qua outbox
 * chung: webhook (payload cũ) + Telegram Radar (target tĩnh + subscriber) HTML
 * kèm plan swing4h. Dedupe ghi sau khi enqueue thành công; retry/backoff do
 * outbox lo, không còn gửi webhook trực tiếp một lần rồi mất.
 */
export async function dispatchStateAlerts(
  inputs: StateAlertInput[],
  market: RadarMarketContext,
  deps: Partial<StateAlertDeps> = {}
): Promise<number> {
  if (process.env.NODE_ENV === "test" || process.env.RADAR_DEMO === "1") return 0;
  if (inputs.length === 0 || inQuietHours()) return 0;

  const io: StateAlertDeps = {
    readSent,
    writeSent,
    readQuiet: readSent,
    writeQuiet: writeSent,
    enqueue: enqueueRadarOutbox,
    drain: drainRadarAlertOutbox,
    ...deps,
  };

  await readRadarRuntimeConfig();
  const runtime = peekRadarRuntimeConfig();
  const url = runtime.alertWebhookUrl;
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  let subscribers: RadarSubscriber[] = [];
  if (botToken) {
    try {
      subscribers = await readActiveRadarSubscribers();
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không đọc được radar_subscribers cho state:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  const targets = botToken ? buildRadarTelegramTargets(runtime.telegramTargets, subscribers) : [];
  const canTelegram = Boolean(botToken) && targets.length > 0;
  if (!url && !canTelegram) return 0;

  const baseUrl = radarPublicBaseUrl();
  const sent = await io.readSent(INVALIDATION_KEY);
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const kept = sent.filter((item) => {
    const at = new Date(item.at).getTime();
    return Number.isFinite(at) && at >= cutoff;
  });
  const keys = new Set(kept.map((item) => item.key));
  const candidates = selectStateAlerts(
    inputs.filter((input) => !isMuted(input.symbol)),
    keys
  );
  if (candidates.length === 0) return 0;
  const suppressedTiers = canTelegram ? await readTelegramSuppressedTiers() : new Set<string>();
  const opts = alertOptions();
  const quietWindow = opts.quietWindowMinutes ?? DEFAULT_ALERT_QUIET_WINDOW_MINUTES;
  const queuedAt = new Date();
  const quietNow = queuedAt.getTime();
  const quietEntries =
    canTelegram && quietWindow > 0
      ? pruneQuietEntries(
          await (io.readQuiet ?? readSent)(RADAR_QUIET_SENT_KEY),
          quietNow
        )
      : [];
  const deliveries: RadarOutboxDelivery[] = [];
  const handledKeys = new Set<string>();
  const quietToRecord = new Set<string>();
  // R5: bật digest thì entry-zone/missed-entry gộp vào một tin Telegram mỗi
  // target; invalidation vẫn là cảnh báo rủi ro nên gửi realtime từng tin.
  const digestEnabled = process.env.RADAR_ALERT_DIGEST === "1";
  const digestCandidates = digestEnabled
    ? candidates.filter((candidate) => candidate.kind !== "invalidation")
    : [];

  for (const candidate of candidates) {
    const { input, kind } = candidate;
    const alertKey = stateAlertKey(input, kind);
    const tier = classifyStateAlertTier(kind, input.score);
    const forCandidate: RadarOutboxDelivery[] = [];
    const quietKey = quietKeyForSymbol(input.symbol);
    const isDigest = digestEnabled && kind !== "invalidation";
    // R4: invalidation luôn gửi (bỏ qua quiet window); entry-zone/missed-entry
    // của symbol vừa có tin Telegram trong cửa sổ thì bỏ nhánh Telegram.
    const quietActive =
      kind !== "invalidation" &&
      canTelegram &&
      isSymbolQuiet(quietEntries, quietKey, quietNow, quietWindow);

    if (url) {
      forCandidate.push({
        alertKey,
        channel: "webhook",
        targetKey: "webhook",
        tier,
        biasLogId: null,
        payload: {
          text: stateAlertText(input, kind, market),
          symbol: input.symbol,
          bias: input.bias,
          price: input.price,
          event: kind,
          at: queuedAt.toISOString(),
          url: `/radar?symbol=${input.symbol}`,
        },
      });
    }

    if (canTelegram && !quietActive && !isDigest) {
      // Invalidation là cảnh báo rủi ro: luôn gửi mọi target, bỏ qua
      // minScore, tiers và precision gate (R2).
      const eligible =
        kind === "invalidation"
          ? selectRadarTelegramTargets(targets, input.score ?? 0, { always: true })
          : selectRadarTelegramTargets(targets, input.score ?? 0, {
              tier,
              suppressedTiers,
              ignoreScore: input.score === null || input.score === undefined,
            });
      if (eligible.length > 0) {
        const html = buildStateAlertHtml(input, kind, market, { baseUrl, now: queuedAt });
        const buttons = buildStateAlertButtons(input, baseUrl);
        for (const target of eligible) {
          forCandidate.push({
            alertKey,
            channel: "telegram",
            targetKey: `telegram:${target.chatId}:${target.threadId ?? ""}`,
            tier,
            biasLogId: null,
            payload: {
              html,
              buttons,
              chatId: target.chatId,
              ...(target.threadId ? { threadId: target.threadId } : {}),
            },
          });
        }
        quietToRecord.add(quietKey);
      }
    }

    if (forCandidate.length === 0) {
      if (quietActive) handledKeys.add(alertKey);
      continue;
    }
    deliveries.push(...forCandidate);
    handledKeys.add(alertKey);
  }

  if (digestCandidates.length > 0 && canTelegram) {
    const groups = new Map<
      string,
      { target: RadarTelegramTarget; items: SelectedStateAlert[] }
    >();
    for (const candidate of digestCandidates) {
      const { input, kind } = candidate;
      if (
        isSymbolQuiet(quietEntries, quietKeyForSymbol(input.symbol), quietNow, quietWindow)
      ) {
        continue;
      }
      const tier = classifyStateAlertTier(kind, input.score);
      const eligible = selectRadarTelegramTargets(targets, input.score ?? 0, {
        tier,
        suppressedTiers,
        ignoreScore: input.score === null || input.score === undefined,
      });
      for (const target of eligible) {
        const targetKey = `telegram:${target.chatId}:${target.threadId ?? ""}`;
        const group = groups.get(targetKey) ?? { target, items: [] };
        group.items.push(candidate);
        groups.set(targetKey, group);
      }
    }
    const digestStamp = queuedAt.toISOString().slice(0, 16);
    for (const [targetKey, group] of groups) {
      const tiers = group.items.map(({ input, kind }) => classifyStateAlertTier(kind, input.score));
      const digestTier: RadarAlertTier = tiers.includes("ACTIONABLE") ? "ACTIONABLE" : "WATCH";
      const buttons: TelegramInlineButton[] = baseUrl
        ? [{ text: "Mở Radar", url: `${baseUrl}/radar` }]
        : [];
      deliveries.push({
        alertKey: `${STATE_DIGEST_ALERT_PREFIX}${digestStamp}|${targetKey}`,
        channel: "telegram",
        targetKey,
        tier: digestTier,
        biasLogId: null,
        payload: {
          html: buildStateDigestHtml(group.items, market, { baseUrl, now: queuedAt }),
          buttons,
          chatId: group.target.chatId,
          ...(group.target.threadId ? { threadId: group.target.threadId } : {}),
        },
      });
      for (const item of group.items) {
        handledKeys.add(stateAlertKey(item.input, item.kind));
        quietToRecord.add(quietKeyForSymbol(item.input.symbol));
      }
    }
  }

  if (deliveries.length > 0) {
    try {
      const inserted = await io.enqueue(deliveries, queuedAt.getTime());
      if (inserted === 0) return 0;
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không ghi được outbox state:",
        error instanceof Error ? error.message : String(error)
      );
      return 0;
    }
  } else if (handledKeys.size === 0) {
    return 0;
  }

  for (const candidate of candidates) {
    const { input, kind } = candidate;
    const alertKey = stateAlertKey(input, kind);
    if (!handledKeys.has(alertKey)) continue;
    kept.push({ key: alertKey, at: queuedAt.toISOString(), symbol: input.symbol });
  }
  try {
    await io.writeSent(kept.slice(-MAX_SENT), INVALIDATION_KEY);
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không lưu được state sent:",
      error instanceof Error ? error.message : String(error)
    );
  }
  if (quietToRecord.size > 0) {
    const additions: SentAlert[] = [...quietToRecord].map((symbol) => ({
      key: `quiet|${symbol}`,
      at: queuedAt.toISOString(),
      symbol,
    }));
    try {
      await (io.writeQuiet ?? writeSent)(
        [...quietEntries, ...additions].slice(-MAX_SENT),
        RADAR_QUIET_SENT_KEY
      );
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không lưu được quiet window state:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  if (deliveries.length === 0) return 0;

  const drained = await io.drain().catch((error) => {
    console.warn(
      "[RADAR-ALERT] Drain outbox state lỗi:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  });
  return drained?.sent ?? 0;
}

function pct(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/** Tiêu đề ngắn theo loại sự kiện cụm. */
export function clusterEventTitle(event: ClusterEvent): string {
  if (event.type === "new") return "Cụm mới";
  if (event.type === "leader-change") return "Leader đổi";
  if (event.type === "strengthening") return "Cụm mạnh lên";
  return "Cụm yếu đi";
}

/** Text thuần — giữ đúng nội dung webhook cũ khi chuyển sang outbox. */
export function buildClusterAlertText(
  event: ClusterEvent,
  market: RadarMarketContext
): string {
  return [
    `[Radar] ${clusterEventTitle(event)}: ${event.label} (${event.side})`,
    `${event.size} coin · TB 24h ${pct(event.avgChangePct)} · ${event.direction === "up" ? "cụm tăng" : "cụm giảm"}`,
    event.type === "leader-change"
      ? `Leader: $${event.leader ?? "—"} · trước $${event.previousLeader ?? "—"}`
      : `Leader: $${event.leader ?? "—"}`,
    event.type === "strengthening" || event.type === "weakening"
      ? `Sức mạnh ${event.deltaPct !== undefined && event.deltaPct > 0 ? "tăng" : "giảm"} ${Math.abs(event.deltaPct ?? 0).toFixed(2)} điểm % so với lần trước`
      : null,
    event.members.length > 0
      ? `Members: ${event.members.slice(0, 10).join(", ")}${event.members.length > 10 ? ` +${event.members.length - 10}` : ""}`
      : null,
    `Regime: ${market.regime} · BTC ${market.btcChangePct?.toFixed(2) ?? "—"}%`,
    "Không phải khuyến nghị đầu tư.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Deep link tới đúng cụm trên Radar. */
export function buildClusterAlertButtons(
  event: ClusterEvent,
  baseUrl: string | null = radarPublicBaseUrl()
): TelegramInlineButton[] {
  if (!baseUrl) return [];
  return [
    {
      text: "Mở cụm Radar",
      url: `${baseUrl}/radar?side=${encodeURIComponent(event.side)}&cluster=${encodeURIComponent(event.clusterId)}`,
    },
  ];
}

/** Tiền tố alertKey của tin cụm gộp — dùng nhận diện cap cụm riêng trong outbox. */
export const CLUSTER_DIGEST_ALERT_PREFIX = "cluster-digest|";

/** Tin Telegram gộp các cụm đáng chú ý trong cùng một lượt radar. */
export function buildClusterDigestHtml(
  events: ClusterEvent[],
  market: RadarMarketContext,
  options: { baseUrl?: string | null; now?: Date } = {}
): string {
  const esc = escapeTelegramHtml;
  const lines: string[] = [
    `🛰️ <b>RADAR CLUSTER</b> · ${events.length} cụm đáng chú ý`,
  ];
  events.forEach((event, index) => {
    if (index > 0) lines.push("");
    lines.push(
      `${index + 1}) <b>${esc(event.label)}</b> · ${esc(clusterEventTitle(event))} · ${event.size} coin · ${event.direction === "up" ? "cụm tăng" : "cụm giảm"}`,
      `   TB 24h <b>${pct(event.avgChangePct)}</b> · side ${esc(event.side)} · leader $${esc(event.leader ?? "—")}${
        event.type === "leader-change" ? ` (trước $${esc(event.previousLeader ?? "—")})` : ""
      }`
    );
    if (event.members.length > 0) {
      const shown = event.members.slice(0, 8).join(", ");
      const more = event.members.length > 8 ? ` +${event.members.length - 8}` : "";
      lines.push(`   Members: ${esc(`${shown}${more}`)}`);
    }
  });
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? pct(market.btcChangePct) : "—"}`,
    "",
    `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`
  );
  return lines.join("\n");
}

export function buildClusterDigestButtons(
  events: ClusterEvent[],
  baseUrl: string | null = radarPublicBaseUrl()
): TelegramInlineButton[] {
  if (!baseUrl) return [];
  return events.map((event) => ({
    text: `Mở cụm ${event.label}`.slice(0, 60),
    url: `${baseUrl}/radar?side=${encodeURIComponent(event.side)}&cluster=${encodeURIComponent(event.clusterId)}`,
  }));
}

/** Chọn cụm đưa vào tin Telegram gộp: mạnh nhất mỗi side và có target nhận. */
export function selectClusterDigestEvents(params: {
  events: ClusterEvent[];
  targets: RadarTelegramTarget[];
  suppressedTiers?: ReadonlySet<string> | readonly string[];
}): ClusterEvent[] {
  return selectClusterTelegramEvents(params.events).filter(
    (event) =>
      selectRadarTelegramTargets(params.targets, 0, {
        tier: classifyClusterAlertTier(event),
        suppressedTiers: params.suppressedTiers,
        ignoreScore: true,
      }).length > 0
  );
}

/** Tin Telegram HTML cho sự kiện cụm — cùng style với alert row. */
export function buildClusterAlertHtml(
  event: ClusterEvent,
  market: RadarMarketContext,
  options: { baseUrl?: string | null; now?: Date } = {}
): string {
  const esc = escapeTelegramHtml;
  const lines: string[] = [
    `🛰️ <b>RADAR CLUSTER</b> · ${esc(clusterEventTitle(event))}`,
    `<b>${esc(event.label)}</b> · ${event.size} coin · ${event.direction === "up" ? "cụm tăng" : "cụm giảm"}`,
    `TB 24h <b>${pct(event.avgChangePct)}</b> · side ${esc(event.side)}`,
    event.type === "leader-change"
      ? `Leader: $${esc(event.leader ?? "—")} · trước $${esc(event.previousLeader ?? "—")}`
      : `Leader: $${esc(event.leader ?? "—")}`,
  ];

  if (event.type === "strengthening" || event.type === "weakening") {
    const delta = Math.abs(event.deltaPct ?? 0).toFixed(2);
    lines.push(
      `Sức mạnh ${event.deltaPct !== undefined && event.deltaPct > 0 ? "tăng" : "giảm"} ${delta} điểm % so với lần trước`
    );
  }
  if (event.members.length > 0) {
    const shown = event.members.slice(0, 10).join(", ");
    const more = event.members.length > 10 ? ` +${event.members.length - 10}` : "";
    lines.push(`Members: ${esc(`${shown}${more}`)}`);
  }
  lines.push(
    `Regime: ${esc(market.regime)} · BTC ${market.btcChangePct !== null ? pct(market.btcChangePct) : "—"}`,
    "",
    `Cập nhật ${vnClock(options.now ?? new Date())} UTC+7 · không phải khuyến nghị đầu tư.`
  );
  return lines.join("\n");
}

/** Payload webhook cũ — giữ nguyên shape để tích hợp hiện có không bị phá. */
export interface RadarClusterWebhookPayload {
  text: string;
  clusterId: string;
  clusterLabel: string;
  event: string;
  side: string;
  at: string;
  url: string;
}

export function buildClusterWebhookPayload(
  event: ClusterEvent,
  market: RadarMarketContext,
  at: Date = new Date()
): RadarClusterWebhookPayload {
  return {
    text: buildClusterAlertText(event, market),
    clusterId: event.clusterId,
    clusterLabel: event.label,
    event: event.type,
    side: event.side,
    at: at.toISOString(),
    url: `/radar?side=${event.side}&cluster=${encodeURIComponent(event.clusterId)}`,
  };
}

/**
 * Dựng delivery outbox cho alert cụm: webhook (payload cũ) + Telegram (HTML +
 * deep link) cho các target được phép theo tier/precision. Hàm thuần để test
 * enqueue; mặc định Telegram chỉ nhận URGENT + ACTIONABLE (R2).
 */
export function buildClusterDeliveries(params: {
  events: ClusterEvent[];
  market: RadarMarketContext;
  day: string;
  webhook: boolean;
  targets: RadarTelegramTarget[];
  baseUrl: string | null;
  at?: Date;
  suppressedTiers?: ReadonlySet<string> | readonly string[];
}): RadarOutboxDelivery[] {
  const at = params.at ?? new Date();
  const deliveries: RadarOutboxDelivery[] = [];

  // Webhook vẫn nhận từng sự kiện với payload cũ.
  if (params.webhook) {
    for (const event of params.events) {
      deliveries.push({
        alertKey: clusterAlertKey(event, params.day),
        channel: "webhook",
        targetKey: "webhook",
        tier: classifyClusterAlertTier(event),
        biasLogId: null,
        payload: buildClusterWebhookPayload(event, params.market, at) as unknown as Record<
          string,
          unknown
        >,
      });
    }
  }

  if (params.targets.length === 0) return deliveries;
  const telegramEvents = selectClusterDigestEvents({
    events: params.events,
    targets: params.targets,
    suppressedTiers: params.suppressedTiers,
  });
  if (telegramEvents.length === 0) return deliveries;

  // Telegram: một tin gộp cho mỗi target, chỉ gồm cụm mạnh nhất mỗi side.
  const groups = new Map<string, { target: RadarTelegramTarget; events: ClusterEvent[] }>();
  for (const event of telegramEvents) {
    const eligible = selectRadarTelegramTargets(params.targets, 0, {
      tier: classifyClusterAlertTier(event),
      suppressedTiers: params.suppressedTiers,
      ignoreScore: true,
    });
    for (const target of eligible) {
      const targetKey = `telegram:${target.chatId}:${target.threadId ?? ""}`;
      const group = groups.get(targetKey) ?? { target, events: [] };
      group.events.push(event);
      groups.set(targetKey, group);
    }
  }
  const stamp = at.toISOString().slice(0, 16);
  for (const [targetKey, group] of groups) {
    const tiers = group.events.map((event) => classifyClusterAlertTier(event));
    const tier: RadarAlertTier = tiers.includes("ACTIONABLE") ? "ACTIONABLE" : "WATCH";
    deliveries.push({
      alertKey: `${CLUSTER_DIGEST_ALERT_PREFIX}${stamp}|${targetKey}`,
      channel: "telegram",
      targetKey,
      tier,
      biasLogId: null,
      payload: {
        html: buildClusterDigestHtml(group.events, params.market, {
          baseUrl: params.baseUrl,
          now: at,
        }),
        buttons: buildClusterDigestButtons(group.events, params.baseUrl),
        clusterEventKeys: group.events.map(clusterAlertEventKey),
        chatId: group.target.chatId,
        ...(group.target.threadId ? { threadId: group.target.threadId } : {}),
      },
    });
  }

  return deliveries;
}

/** I/O của `dispatchClusterAlerts` — inject để test không cần DB/outbox thật. */
export interface ClusterAlertDeps {
  readSent: (key?: string) => Promise<SentAlert[]>;
  writeSent: (sent: SentAlert[], key?: string) => Promise<void>;
  enqueue: typeof enqueueRadarOutbox;
  drain: typeof drainRadarAlertOutbox;
  /** Ghi log sự kiện cụm để đo outcome thật. */
  recordClusters: (rows: ClusterAlertLogRow[]) => Promise<number>;
  /** Giành suất ghi config auto-tune (mặc định dùng DB). */
  claimAutoTune?: (now: number, next: number) => Promise<boolean>;
  /** Đọc trạng thái auto-tune (mặc định dùng DB). */
  readAutoTuneState?: () => Promise<ClusterAutoTuneState | null>;
  /** Ghi nhận đề xuất auto-tune bị chặn (mặc định dùng DB). */
  recordAutoTuneBlocked?: (entry: ClusterAutoTuneBlocked) => Promise<void>;
}

/**
 * Gửi cảnh báo cấp cụm: cụm mới, leader đổi, mạnh/yếu đi.
 *
 * Cùng đường với alert row: ghi outbox TRƯỚC khi gửi, dedupe ghi sau khi
 * enqueue thành công, retry/backoff do outbox lo. Gồm webhook (payload cũ) và
 * Telegram (HTML) cho target env + subscriber; lỗi tạm thời để lại PENDING.
 */
export async function dispatchClusterAlerts(
  events: ClusterEvent[],
  market: RadarMarketContext,
  deps: Partial<ClusterAlertDeps> & {
    force?: boolean;
    /** Giá member từ snapshot lúc alert — entry thật cho outcome cụm. */
    memberPrices?: Record<string, number>;
  } = {}
): Promise<number> {
  if (process.env.NODE_ENV === "test" || process.env.RADAR_DEMO === "1") return 0;
  if (events.length === 0) return 0;

  const io: ClusterAlertDeps = {
    readSent,
    writeSent,
    enqueue: enqueueRadarOutbox,
    drain: drainRadarAlertOutbox,
    recordClusters: recordClusterAlertLogs,
    ...deps,
  };

  // Cluster có thể chạy trước lần đọc config nào trong request → tự await để
  // lấy kênh/minScore mới nhất từ DB thay vì env cũ trong cache.
  await readRadarRuntimeConfig();
  const runtime = peekRadarRuntimeConfig();
  const url = runtime.alertWebhookUrl;
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  let subscribers: RadarSubscriber[] = [];
  if (botToken) {
    try {
      subscribers = await readActiveRadarSubscribers();
    } catch (error) {
      console.warn(
        "[RADAR-ALERT] Không đọc được radar_subscribers cho cluster:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  const targets = botToken ? buildRadarTelegramTargets(runtime.telegramTargets, subscribers) : [];
  const canTelegram = Boolean(botToken) && targets.length > 0;
  if (!url && !canTelegram) return 0;

  const baseUrl = radarPublicBaseUrl();
  const day = new Date().toISOString().slice(0, 10);
  const sent = await io.readSent(CLUSTER_KEY);
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const kept = sent.filter((item) => {
    const at = new Date(item.at).getTime();
    return Number.isFinite(at) && at >= cutoff;
  });
  const keys = new Set(kept.map((item) => item.key));
  const opts = alertOptions();
  const mutedLabels = new Set(
    String(peekRadarRuntimeConfig().alertClusterMutedLabels ?? "")
      .split(",")
      .map((label) => label.trim().toLowerCase())
      .filter(Boolean)
  );
  const activeEvents =
    mutedLabels.size === 0
      ? events
      : events.filter(
          (event) => !mutedLabels.has(String(event.label ?? "").trim().toLowerCase())
        );

  const nowMs = Date.now();
  const cooldownStart = nowMs - (opts.cooldownHours ?? CLUSTER_ALERT_COOLDOWN_HOURS) * 3_600_000;
  const repeatSince = nowMs - KEEP_DAYS * 86_400_000;
  const candidates = (deps.force
    ? selectClusterAlertEvents(activeEvents, new Set(), day)
    : selectClusterAlertEvents(activeEvents, keys, day)
  ).filter((event) =>
    deps.force
      ? true
      : !isClusterCooling(event, kept, cooldownStart, nowMs) &&
        !isClusterRepeatAlert(event, kept, repeatSince, nowMs)
  );
  if (candidates.length === 0) return 0;

  const queuedAt = new Date();
  const suppressedTiers = canTelegram ? await readTelegramSuppressedTiers() : new Set<string>();
  const deliveries = buildClusterDeliveries({
    events: candidates,
    market,
    day,
    webhook: Boolean(url),
    targets: canTelegram ? targets : [],
    baseUrl,
    at: queuedAt,
    suppressedTiers,
  });
  if (deliveries.length === 0) return 0;

  try {
    const inserted = await io.enqueue(deliveries, queuedAt.getTime(), {
      skipClusterCap: Boolean(deps.force),
    });
    if (inserted === 0) return 0;
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không ghi được outbox cluster:",
      error instanceof Error ? error.message : String(error)
    );
    return 0;
  }

  // Tin Telegram gộp có alertKey riêng, nên dedupe từng sự kiện dựa trên việc
  // sự kiện có được gửi qua webhook hoặc có mặt trong tin gộp hay không.
  const telegramEvents = canTelegram
    ? selectClusterDigestEvents({ events: candidates, targets, suppressedTiers })
    : [];
  const handledEvents = new Set<ClusterEvent>(
    candidates.filter((event) => Boolean(url) || telegramEvents.includes(event))
  );
  for (const event of candidates) {
    if (!handledEvents.has(event)) continue;
    kept.push({
      key: clusterAlertKey(event, day),
      at: queuedAt.toISOString(),
      symbol: clusterMemberKey(event),
      ...(event.leader ? { leader: event.leader } : {}),
      members: event.members.map((member) => member.toUpperCase()),
    });
  }

  // RADAR-CLUSTER-OUTCOME: ghi sự kiện cụm đã alert (không ghi tin test).
  if (!deps.force) {
    const logRows = candidates
      .filter((event) => handledEvents.has(event))
      .map((event) =>
        buildClusterAlertLogRow({
          event,
          tier: classifyClusterAlertTier(event),
          channels: [
            ...(url ? ["webhook"] : []),
            ...(telegramEvents.includes(event) ? ["telegram"] : []),
          ],
          prices: deps.memberPrices ?? null,
          btcPrice: market.btcPrice ?? null,
          loggedAt: queuedAt,
        })
      );
    if (logRows.length > 0) {
      await io.recordClusters(logRows).catch((error) => {
        console.warn(
          "[RADAR-ALERT] Không ghi được log alert cụm:",
          error instanceof Error ? error.message : String(error)
        );
        return 0;
      });
    }
  }

  if (peekRadarRuntimeConfig().alertClusterAutoTune && !deps.force) {
    const nowMs = Date.now();
    const current = peekRadarRuntimeConfig().alertClusterMinMovePct;
    const state = await (io.readAutoTuneState ?? readClusterAutoTuneState)().catch(
      () => null
    );
    const plan = planClusterAutoTune({
      current,
      candidateCount: candidates.length,
      now: nowMs,
      state,
    });
    const recordBlocked = io.recordAutoTuneBlocked ?? recordClusterAutoTuneBlocked;
    if (plan.shouldWrite) {
      const claimed = await (io.claimAutoTune ?? claimClusterAutoTuneWrite)(
        nowMs,
        plan.next
      ).catch(() => false);
      if (claimed) {
        await updateRadarRuntimeConfig(
          { alertClusterMinMovePct: plan.next },
          "auto-tune"
        ).catch(() => {});
      } else {
        await recordBlocked({
          at: nowMs,
          blockedBy: "claim-rejected",
          current,
          next: plan.next,
          candidateCount: candidates.length,
        }).catch(() => {});
      }
    } else if (plan.blockedBy === "interval" || plan.blockedBy === "daily-cap") {
      await recordBlocked({
        at: nowMs,
        blockedBy: plan.blockedBy,
        current,
        next: plan.next,
        candidateCount: candidates.length,
      }).catch(() => {});
    }
  }

  try {
    await io.writeSent(kept.slice(-MAX_SENT), CLUSTER_KEY);
  } catch (error) {
    console.warn(
      "[RADAR-ALERT] Không lưu được cluster sent:",
      error instanceof Error ? error.message : String(error)
    );
  }

  const drained = await io.drain().catch((error) => {
    console.warn(
      "[RADAR-ALERT] Drain outbox cluster lỗi:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  });
  return drained?.sent ?? 0;
}
