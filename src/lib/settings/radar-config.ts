// RADAR-CONFIG — cấu hình runtime cho radar/catalyst, lưu trong `app_settings`.
//
// Env chỉ còn là ĐƯỜNG FALLBACK: giá trị trong DB (key `radar.config`) được ưu
// tiên; env dùng khi DB chưa có key, đọc DB lỗi, hoặc một field chưa từng lưu.
// Nhờ vậy đổi ngưỡng/URL trên Admin không cần restart server (cache 10 giây, và
// admin save sẽ cập nhật cache ngay).
//
// Module này KHÔNG import route/UI; consumer đọc qua `readRadarRuntimeConfig()`
// (async, có cache) hoặc `peekRadarRuntimeConfig()` (sync, dùng trong hàm sync
// sau khi request đã await bản async ở đầu).

import { eq } from "drizzle-orm";
import { assertPublicHttpUrl } from "@/lib/net/safe-fetch";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import {
  RADAR_TELEGRAM_TARGETS_ENV,
  coerceRadarTelegramTargets,
  parseRadarTelegramTargets,
  type RadarTelegramTarget,
} from "./radar-telegram-targets";

export const RADAR_CONFIG_KEY = "radar.config";
export const RADAR_CONFIG_CACHE_MS = 10_000;

export type RadarConfigGroup = "cluster" | "alert" | "catalyst" | "scheduler";

export interface RadarRuntimeConfig {
  // Cụm rotation
  clusterUniverse: number;
  clusterThreshold: number;
  clusterMaxSize: number;
  enrichPerSide: number;
  unusualCandidates: number;
  // Alert radar (RADAR-03/06)
  alertWebhookUrl: string | null;
  /** Kênh Telegram tĩnh (DB > env); subscriber /start được ghép thêm khi gửi. */
  telegramTargets: RadarTelegramTarget[];
  alertMinScore: number;
  alertMinEntry: number;
  alertMaxImpulseHours: number;
  alertCooldownHours: number;
  /** R3: số xác nhận tối thiểu để ACTIONABLE vào Telegram (0 = tắt cổng). */
  alertMinConfirmations: number;
  /** R4: quiet window theo symbol dùng chung giữa các họ alert Telegram (phút). */
  alertQuietWindowMinutes: number;
  /** Cap tin/ngày/kênh cho ACTIONABLE/WATCH (0 = không giới hạn, URGENT miễn). */
  alertDailyCap: number;
  /** Cap riêng cho tin cụm mỗi ngày mỗi kênh (0 = không giới hạn). */
  alertClusterDailyCap: number;
  /** Cap cho cụm mới/đổi leader (quan trọng hơn). */
  alertClusterHighDailyCap: number;
  /** Cap cho cụm tăng/giảm độ mạnh (nhiễu hơn). */
  alertClusterLowDailyCap: number;
  /** Ngưỡng biên độ tối thiểu của cụm để gửi alert (%). */
  alertClusterMinMovePct: number;
  /** Số coin tối thiểu của cụm để gửi alert. */
  alertClusterMinSize: number;
  /** Nhãn cụm bị tắt, cách nhau bằng dấu phẩy. */
  alertClusterMutedLabels: string;
  /** Tự điều chỉnh ngưỡng cụm theo mức dùng cap. */
  alertClusterAutoTune: boolean;
  // Catalyst (RADAR-06)
  catalystTriggerVolumeZ: number;
  catalystTriggerVolumeRatio: number;
  catalystTriggerAbsChangePct: number;
  catalystLlmEnabled: boolean;
  catalystLlmDailyLimit: number;
  catalystPerIpPerMin: number;
  catalystStaleCooldownHours: number;
  // Nhịp job catalyst trong FastAPI (SCHEDULER_CATALYST_*)
  schedulerEnabled: boolean;
  schedulerAnnouncementsMinutes: number;
  schedulerNewsMinutes: number;
  schedulerUnlocksMinutes: number;
  // Nhịp job cohort/ledger/alert (SCHEDULER_RADAR_COHORT_MINUTES)
  schedulerCohortMinutes: number;
  // Nhịp job outcome radar_bias_log (SCHEDULER_RADAR_BIAS_OUTCOME_MINUTES)
  schedulerBiasOutcomeMinutes: number;
}

export interface RadarConfigField {
  key: keyof RadarRuntimeConfig;
  env: string;
  label: string;
  hint: string;
  group: RadarConfigGroup;
  type: "int" | "float" | "bool" | "url" | "targets" | "text";
  min?: number;
  max?: number;
  step?: number;
}

export const RADAR_CONFIG_GROUPS: Array<{ id: RadarConfigGroup; label: string; hint: string }> = [
  {
    id: "cluster",
    label: "Cụm rotation",
    hint: "Universe quét cụm, ngưỡng tương quan residual và số coin enrich mỗi tab.",
  },
  {
    id: "alert",
    label: "Alert radar",
    hint: "Webhook + ngưỡng gửi alert (cả alert kèm catalyst). Để trống URL = tắt alert.",
  },
  {
    id: "catalyst",
    label: "Catalyst",
    hint: "Điều kiện mở panel, LLM tóm tắt, rate limit và cooldown cảnh báo STALE.",
  },
  {
    id: "scheduler",
    label: "Nhịp job scheduler (FastAPI)",
    hint: "FastAPI đọc lại DB mỗi 30 giây và reschedule khi nhịp đổi — không cần restart. Nhịp catalyst ở đây cũng là ngưỡng cảnh báo STALE: tắt job (bỏ bật hoặc đặt nhịp 0) thì nguồn đó không bị báo STALE. Nhịp cohort là khoảng cách tối thiểu giữa hai lượt ghi ledger/gửi alert. Token scheduler vẫn nằm ở env.",
  },
];

export const RADAR_CONFIG_FIELDS: RadarConfigField[] = [
  {
    key: "clusterUniverse",
    env: "RADAR_CLUSTER_UNIVERSE",
    label: "Universe quét cụm",
    hint: "Số coin đưa vào tính cụm (0 = tắt cụm). Tự nâng lên đủ chỗ cho 3 tab.",
    group: "cluster",
    type: "int",
    min: 0,
    max: 60,
  },
  {
    key: "clusterThreshold",
    env: "RADAR_CLUSTER_THRESHOLD",
    label: "Ngưỡng tương quan",
    hint: "Correlation residual tối thiểu để ghép cụm (0.3–0.9).",
    group: "cluster",
    type: "float",
    min: 0.3,
    max: 0.9,
    step: 0.01,
  },
  {
    key: "clusterMaxSize",
    env: "RADAR_CLUSTER_MAX_SIZE",
    label: "Cụm tối đa",
    hint: "Chặn siêu cụm (3–20 member).",
    group: "cluster",
    type: "int",
    min: 3,
    max: 20,
  },
  {
    key: "enrichPerSide",
    env: "RADAR_ENRICH_PER_SIDE",
    label: "Enrich mỗi tab",
    hint: "Số coin lấy klines/OI/funding cho mỗi bên (5–15).",
    group: "cluster",
    type: "int",
    min: 5,
    max: 15,
  },
  {
    key: "unusualCandidates",
    env: "RADAR_UNUSUAL_CANDIDATES",
    label: "Ứng viên unusual",
    hint: "Số coin quét cho tab unusual (6–20).",
    group: "cluster",
    type: "int",
    min: 6,
    max: 20,
  },
  {
    key: "alertWebhookUrl",
    env: "RADAR_ALERT_WEBHOOK_URL",
    label: "Webhook alert radar",
    hint: "URL http(s) nhận JSON {text}; để trống = tắt alert.",
    group: "alert",
    type: "url",
  },
  {
    key: "telegramTargets",
    env: RADAR_TELEGRAM_TARGETS_ENV,
    label: "Kênh Telegram",
    hint: "Mảng JSON [{chatId, threadId?, label?, minScore?, tiers?}]. Mỗi kênh/topic có ngưỡng score và tier riêng; thiếu tiers = URGENT + ACTIONABLE (WATCH chỉ vào webhook). Để trống = chỉ còn subscriber /start và webhook.",
    group: "alert",
    type: "targets",
  },
  {
    key: "alertMinScore",
    env: "RADAR_ALERT_MIN_SCORE",
    label: "Score tối thiểu",
    hint: "0–100.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertMinEntry",
    env: "RADAR_ALERT_MIN_ENTRY",
    label: "Entry quality tối thiểu",
    hint: "0–100.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertMaxImpulseHours",
    env: "RADAR_ALERT_MAX_IMPULSE_HOURS",
    label: "Impulse tối đa (giờ)",
    hint: "Bỏ qua coin đã chạy quá lâu (0–168).",
    group: "alert",
    type: "int",
    min: 0,
    max: 168,
  },
  {
    key: "alertCooldownHours",
    env: "RADAR_ALERT_COOLDOWN_HOURS",
    label: "Cooldown theo symbol (giờ)",
    hint: "0–168.",
    group: "alert",
    type: "int",
    min: 0,
    max: 168,
  },
  {
    key: "alertQuietWindowMinutes",
    env: "RADAR_ALERT_QUIET_WINDOW_MINUTES",
    label: "Quiet window theo symbol (phút)",
    hint: "Sau khi Telegram đã gửi tin cho một symbol, tin khác của cùng symbol (row/state, kể cả entry-zone) trong N phút bị bỏ để không dội kênh. 0 = tắt; invalidation luôn gửi; webhook không bị cửa sổ này.",
    group: "alert",
    type: "int",
    min: 0,
    max: 1440,
  },
  {
    key: "alertDailyCap",
    env: "RADAR_ALERT_DAILY_CAP",
    label: "Cap tin/ngày/kênh",
    hint: "Số tin tối đa mỗi kênh đích mỗi ngày cho ACTIONABLE/WATCH. URGENT có ngân sách riêng, không bị cap chặn. 0 = không giới hạn; tin vượt cap ghi SUPPRESSED trong outbox.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertClusterDailyCap",
    env: "RADAR_CLUSTER_ALERT_DAILY_CAP",
    label: "Cap tin cụm/ngày/kênh",
    hint: "Số tin cụm (đã gộp mỗi lượt) tối đa mỗi kênh đích mỗi ngày. Tách khỏi cap chung để cụm không chiếm hết ngân sách. 0 = không giới hạn; tin vượt cap ghi SUPPRESSED trong outbox.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertClusterHighDailyCap",
    env: "RADAR_CLUSTER_HIGH_ALERT_DAILY_CAP",
    label: "Cap cụm quan trọng/ngày/kênh",
    hint: "Cap cho cụm mới và đổi leader. 0 = không giới hạn.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertClusterLowDailyCap",
    env: "RADAR_CLUSTER_LOW_ALERT_DAILY_CAP",
    label: "Cap cụm cập nhật/ngày/kênh",
    hint: "Cap cho cụm tăng/giảm độ mạnh. 0 = không giới hạn.",
    group: "alert",
    type: "int",
    min: 0,
    max: 100,
  },
  {
    key: "alertClusterMinMovePct",
    env: "RADAR_CLUSTER_MIN_MOVE_PCT",
    label: "Biên độ tối thiểu của cụm (%)",
    hint: "Cụm có |TB 24h| nhỏ hơn ngưỡng này bị bỏ.",
    group: "alert",
    type: "float",
    min: 0,
    max: 100,
    step: 0.5,
  },
  {
    key: "alertClusterMinSize",
    env: "RADAR_CLUSTER_MIN_SIZE",
    label: "Số coin tối thiểu của cụm",
    hint: "Cụm nhỏ hơn số này bị bỏ.",
    group: "alert",
    type: "int",
    min: 3,
    max: 20,
  },
  {
    key: "alertClusterMutedLabels",
    env: "RADAR_CLUSTER_MUTED_LABELS",
    label: "Nhãn cụm bị tắt",
    hint: "Danh sách nhãn cụm, cách nhau bằng dấu phẩy. Để trống = không tắt nhãn nào.",
    group: "alert",
    type: "text",
  },
  {
    key: "alertClusterAutoTune",
    env: "RADAR_CLUSTER_AUTO_TUNE",
    label: "Tự điều chỉnh ngưỡng cụm",
    hint: "Bật để tự tăng/giảm biên độ tối thiểu theo mức dùng cap.",
    group: "alert",
    type: "bool",
  },
  {
    key: "alertMinConfirmations",
    env: "RADAR_ALERT_MIN_CONFIRMATIONS",
    label: "Xác nhận tối thiểu cho Telegram",
    hint: "ACTIONABLE cần ≥ N xác nhận (catalyst, cụm ≥3, spotLed, impulse ≤3h, không chaseRisk, funding <0.05%/8h, thanh khoản tốt) mới gửi Telegram. 0 = tắt cổng; URGENT miễn; invalidation luôn gửi.",
    group: "alert",
    type: "int",
    min: 0,
    max: 7,
  },
  {
    key: "catalystTriggerVolumeZ",
    env: "CATALYST_TRIGGER_VOLUME_Z",
    label: "Volume z-score",
    hint: "Panel mở khi volume z >= ngưỡng này.",
    group: "catalyst",
    type: "float",
    min: 0,
    max: 10,
    step: 0.1,
  },
  {
    key: "catalystTriggerVolumeRatio",
    env: "CATALYST_TRIGGER_VOLUME_RATIO",
    label: "Volume / TB 7 ngày",
    hint: "Panel mở khi tỷ lệ volume >= ngưỡng này.",
    group: "catalyst",
    type: "float",
    min: 0,
    max: 10,
    step: 0.1,
  },
  {
    key: "catalystTriggerAbsChangePct",
    env: "CATALYST_TRIGGER_ABS_CHANGE_PCT",
    label: "|Biến động 24h| (%)",
    hint: "Panel mở khi |change| >= ngưỡng này.",
    group: "catalyst",
    type: "float",
    min: 0,
    max: 100,
    step: 0.5,
  },
  {
    key: "catalystLlmEnabled",
    env: "CATALYST_LLM_ENABLED",
    label: "Dùng LLM tóm tắt",
    hint: "Tắt = chỉ template facts-only, không gọi provider.",
    group: "catalyst",
    type: "bool",
  },
  {
    key: "catalystLlmDailyLimit",
    env: "CATALYST_LLM_DAILY_LIMIT",
    label: "Trần LLM / ngày",
    hint: "0 = không giới hạn; vượt trần tự fallback template.",
    group: "catalyst",
    type: "int",
    min: 0,
    max: 100_000,
  },
  {
    key: "catalystPerIpPerMin",
    env: "CATALYST_PER_IP_PER_MIN",
    label: "Rate limit / IP / phút",
    hint: "Áp cho endpoint panel catalyst (1–10000).",
    group: "catalyst",
    type: "int",
    min: 1,
    max: 10_000,
  },
  {
    key: "catalystStaleCooldownHours",
    env: "CATALYST_STALE_ALERT_COOLDOWN_HOURS",
    label: "Cooldown STALE (giờ)",
    hint: "1–168; giờ tối thiểu giữa 2 cảnh báo cùng nguồn (giá trị <1 được coi là 1) để job 5 phút không spam feed chết.",
    group: "catalyst",
    type: "int",
    min: 1,
    max: 168,
  },
  {
    key: "schedulerEnabled",
    env: "SCHEDULER_CATALYST_ENABLED",
    label: "Bật job catalyst",
    hint: "Tắt = FastAPI gỡ cả 3 job khỏi APScheduler.",
    group: "scheduler",
    type: "bool",
  },
  {
    key: "schedulerAnnouncementsMinutes",
    env: "SCHEDULER_CATALYST_ANNOUNCEMENTS_MINUTES",
    label: "Nhịp announcements (phút)",
    hint: "0 = tắt riêng job announcements (0–1440).",
    group: "scheduler",
    type: "int",
    min: 0,
    max: 1440,
  },
  {
    key: "schedulerNewsMinutes",
    env: "SCHEDULER_CATALYST_NEWS_MINUTES",
    label: "Nhịp news RSS (phút)",
    hint: "0 = tắt riêng job news (0–1440).",
    group: "scheduler",
    type: "int",
    min: 0,
    max: 1440,
  },
  {
    key: "schedulerUnlocksMinutes",
    env: "SCHEDULER_CATALYST_UNLOCKS_MINUTES",
    label: "Nhịp unlocks (phút)",
    hint: "0 = tắt riêng job unlocks (0–1440).",
    group: "scheduler",
    type: "int",
    min: 0,
    max: 1440,
  },
  {
    key: "schedulerCohortMinutes",
    env: "SCHEDULER_RADAR_COHORT_MINUTES",
    label: "Nhịp cohort/ledger/alert (phút)",
    hint: "0 = tắt job. FastAPI gọi POST /api/market/radar/cohort theo nhịp này; đây cũng là khoảng cách tối thiểu giữa 2 lượt (khoá DB, sàn 10 phút) nên nhiều instance không chạy trùng. Đổi nhịp không cần restart FastAPI.",
    group: "scheduler",
    type: "int",
    min: 0,
    max: 1440,
  },
  {
    key: "schedulerBiasOutcomeMinutes",
    env: "SCHEDULER_RADAR_BIAS_OUTCOME_MINUTES",
    label: "Nhịp tính outcome bias (phút)",
    hint: "0 = tắt job. FastAPI gọi POST /api/market/radar/bias-outcomes theo nhịp này để điền close/relative/MFE/MAE cho horizon 1h–7d trong radar_bias_log. Idempotent, chỉ đọc log — không đổi bias hiển thị.",
    group: "scheduler",
    type: "int",
    min: 0,
    max: 1440,
  },
];

/** Nhịp job tối đa — khớp `CATALYST_MAX_INTERVAL_MINUTES` của FastAPI. */
export const SCHEDULER_MAX_INTERVAL_MINUTES = 1440;

/** Giá trị fallback lấy từ env (đúng như hành vi trước khi có config DB). */
export function envRadarConfig(env: NodeJS.ProcessEnv = process.env): RadarRuntimeConfig {
  const num = (name: string, fallback: number) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  const rawValue = (name: string) => String(env[name] ?? "").trim();
  // Cùng quy ước với FastAPI (`backend/scheduler.py`): "0/false/no/off" là tắt;
  // giá trị rác giữ fallback thay vì âm thầm gỡ job.
  const flag = (name: string, fallback: boolean) => {
    const raw = rawValue(name).toLowerCase();
    if (!raw) return fallback;
    if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") return true;
    if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false;
    return fallback;
  };
  // "0" = gỡ job, nhịp âm = 0, nhịp > 1440 bị kẹp — đúng như `_as_minutes`
  // bên FastAPI. Lệch ở đây làm health báo STALE cho job đã bị gỡ (nhịp âm /
  // enabled=false) hoặc bỏ sót feed chết (ngưỡng quá rộng khi nhịp > 1440).
  const schedulerMinutes = (name: string, fallback: number) => {
    const raw = rawValue(name);
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(SCHEDULER_MAX_INTERVAL_MINUTES, Math.max(0, Math.floor(value)));
  };
  return {
    clusterUniverse: num("RADAR_CLUSTER_UNIVERSE", 32),
    clusterThreshold: num("RADAR_CLUSTER_THRESHOLD", 0.6),
    clusterMaxSize: num("RADAR_CLUSTER_MAX_SIZE", 8),
    enrichPerSide: num("RADAR_ENRICH_PER_SIDE", 10),
    unusualCandidates: num("RADAR_UNUSUAL_CANDIDATES", 12),
    alertWebhookUrl: env.RADAR_ALERT_WEBHOOK_URL?.trim() || null,
    telegramTargets: parseRadarTelegramTargets(env[RADAR_TELEGRAM_TARGETS_ENV]),
    alertMinScore: num("RADAR_ALERT_MIN_SCORE", 75),
    alertMinEntry: num("RADAR_ALERT_MIN_ENTRY", 50),
    alertMaxImpulseHours: num("RADAR_ALERT_MAX_IMPULSE_HOURS", 12),
    alertCooldownHours: num("RADAR_ALERT_COOLDOWN_HOURS", 6),
    alertMinConfirmations: Math.min(7, Math.floor(num("RADAR_ALERT_MIN_CONFIRMATIONS", 2))),
    alertQuietWindowMinutes: Math.min(
      1440,
      Math.floor(num("RADAR_ALERT_QUIET_WINDOW_MINUTES", 60))
    ),
    alertDailyCap: Math.min(100, Math.floor(num("RADAR_ALERT_DAILY_CAP", 30))),
    alertClusterDailyCap: Math.min(
      100,
      Math.floor(num("RADAR_CLUSTER_ALERT_DAILY_CAP", 8))
    ),
    alertClusterHighDailyCap: Math.min(
      100,
      Math.floor(num("RADAR_CLUSTER_HIGH_ALERT_DAILY_CAP", 8))
    ),
    alertClusterLowDailyCap: Math.min(
      100,
      Math.floor(num("RADAR_CLUSTER_LOW_ALERT_DAILY_CAP", 4))
    ),
    alertClusterMinMovePct: Math.min(
      100,
      Math.max(0, num("RADAR_CLUSTER_MIN_MOVE_PCT", 3))
    ),
    alertClusterMinSize: Math.min(
      20,
      Math.max(3, Math.floor(num("RADAR_CLUSTER_MIN_SIZE", 3)))
    ),
    alertClusterMutedLabels: String(env.RADAR_CLUSTER_MUTED_LABELS ?? "").trim(),
    alertClusterAutoTune: flag("RADAR_CLUSTER_AUTO_TUNE", false),
    catalystTriggerVolumeZ: num("CATALYST_TRIGGER_VOLUME_Z", 2),
    catalystTriggerVolumeRatio: num("CATALYST_TRIGGER_VOLUME_RATIO", 2.2),
    catalystTriggerAbsChangePct: num("CATALYST_TRIGGER_ABS_CHANGE_PCT", 10),
    catalystLlmEnabled: flag("CATALYST_LLM_ENABLED", true),
    catalystLlmDailyLimit: num("CATALYST_LLM_DAILY_LIMIT", 200),
    catalystPerIpPerMin: Math.max(1, Math.floor(num("CATALYST_PER_IP_PER_MIN", 20))),
    catalystStaleCooldownHours: num("CATALYST_STALE_ALERT_COOLDOWN_HOURS", 6),
    schedulerEnabled: flag("SCHEDULER_CATALYST_ENABLED", true),
    schedulerAnnouncementsMinutes: schedulerMinutes("SCHEDULER_CATALYST_ANNOUNCEMENTS_MINUTES", 5),
    schedulerNewsMinutes: schedulerMinutes("SCHEDULER_CATALYST_NEWS_MINUTES", 15),
    schedulerUnlocksMinutes: schedulerMinutes("SCHEDULER_CATALYST_UNLOCKS_MINUTES", 60),
    schedulerCohortMinutes: num("SCHEDULER_RADAR_COHORT_MINUTES", 30),
    schedulerBiasOutcomeMinutes: num("SCHEDULER_RADAR_BIAS_OUTCOME_MINUTES", 10),
  };
}

export class RadarConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RadarConfigError";
  }
}

function fieldSpec(key: keyof RadarRuntimeConfig): RadarConfigField {
  const spec = RADAR_CONFIG_FIELDS.find((field) => field.key === key);
  if (!spec) throw new RadarConfigError(`Không có tham số ${String(key)}.`);
  return spec;
}

/** Ép + kiểm tra một giá trị theo spec. Ném RadarConfigError nếu sai. */
export function coerceFieldValue(
  spec: RadarConfigField,
  raw: unknown
): RadarRuntimeConfig[keyof RadarRuntimeConfig] {
  if (spec.type === "bool") {
    if (typeof raw === "boolean") return raw;
    if (raw === "true" || raw === "1" || raw === 1) return true;
    if (raw === "false" || raw === "0" || raw === 0) return false;
    throw new RadarConfigError(`${spec.label}: phải là bật/tắt.`);
  }
  if (spec.type === "targets") {
    try {
      return coerceRadarTelegramTargets(raw, spec.label);
    } catch (error) {
      throw new RadarConfigError(
        error instanceof Error ? error.message : `${spec.label}: giá trị không hợp lệ.`
      );
    }
  }
  if (spec.type === "url") {
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw !== "string") throw new RadarConfigError(`${spec.label}: URL không hợp lệ.`);
    const value = raw.trim();
    if (!value) return null;
    if (!/^https?:\/\/\S+$/i.test(value)) {
      throw new RadarConfigError(`${spec.label}: URL phải bắt đầu bằng http(s)://.`);
    }
    return value.slice(0, 500);
  }
  if (spec.type === "text") {
    if (raw === null || raw === undefined) return "";
    return String(raw).trim().slice(0, 500);
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) throw new RadarConfigError(`${spec.label}: phải là số.`);
  const min = spec.min ?? 0;
  const max = spec.max ?? Number.MAX_SAFE_INTEGER;
  if (value < min || value > max) {
    throw new RadarConfigError(`${spec.label}: phải trong khoảng ${min}–${max}.`);
  }
  return spec.type === "int" ? Math.floor(value) : value;
}

/**
 * Gộp config đã lưu trong DB lên trên env fallback. Chỉ nhận field đã biết;
 * field lưu hỏng bị bỏ qua (dùng env) thay vì làm sập request.
 */
export function resolveRadarConfig(
  stored: unknown,
  env: NodeJS.ProcessEnv = process.env
): { config: RadarRuntimeConfig; applied: Array<keyof RadarRuntimeConfig> } {
  const config = envRadarConfig(env);
  const applied: Array<keyof RadarRuntimeConfig> = [];
  if (!stored || typeof stored !== "object") return { config, applied };
  const values = (stored as { values?: unknown }).values;
  if (!values || typeof values !== "object") return { config, applied };

  for (const spec of RADAR_CONFIG_FIELDS) {
    if (!(spec.key in (values as Record<string, unknown>))) continue;
    try {
      const coerced = coerceFieldValue(spec, (values as Record<string, unknown>)[spec.key]);
      (config as unknown as Record<string, unknown>)[spec.key] = coerced;
      applied.push(spec.key);
    } catch {
      // Giá trị lưu hỏng → giữ env fallback.
    }
  }
  return { config, applied };
}

interface CacheState {
  config: RadarRuntimeConfig;
  applied: Array<keyof RadarRuntimeConfig>;
  stored: Partial<RadarRuntimeConfig>;
  updatedAt: string | null;
  updatedBy: string | null;
  expires: number;
}

let cache: CacheState | null = null;
let inflight: Promise<CacheState> | null = null;

async function loadFromDb(): Promise<CacheState> {
  try {
    const [row] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, RADAR_CONFIG_KEY))
      .limit(1);
    const value = row?.value as
      | { values?: Partial<RadarRuntimeConfig>; updatedAt?: string; updatedBy?: string }
      | undefined;
    const { config, applied } = resolveRadarConfig(value);
    return {
      config,
      applied,
      stored: value?.values ?? {},
      updatedAt: value?.updatedAt ?? null,
      updatedBy: value?.updatedBy ?? null,
      expires: Date.now() + RADAR_CONFIG_CACHE_MS,
    };
  } catch (error) {
    console.warn(
      "[RADAR-CONFIG] Không đọc được cấu hình từ DB, dùng env fallback:",
      error instanceof Error ? error.message : String(error)
    );
    return {
      config: envRadarConfig(),
      applied: [],
      stored: {},
      updatedAt: null,
      updatedBy: null,
      expires: Date.now() + 5_000,
    };
  }
}

export interface RadarConfigSnapshot {
  config: RadarRuntimeConfig;
  applied: Array<keyof RadarRuntimeConfig>;
  stored: Partial<RadarRuntimeConfig>;
  updatedAt: string | null;
  updatedBy: string | null;
}

function snapshot(state: CacheState): RadarConfigSnapshot {
  return {
    config: state.config,
    applied: state.applied,
    stored: state.stored,
    updatedAt: state.updatedAt,
    updatedBy: state.updatedBy,
  };
}

/** Đọc config hiện hành (DB > env > default), cache ngắn để không query mỗi row. */
export async function readRadarRuntimeConfig(): Promise<RadarConfigSnapshot> {
  if (cache && cache.expires > Date.now()) return snapshot(cache);
  if (!inflight) {
    inflight = loadFromDb().finally(() => {
      inflight = null;
    });
  }
  cache = await inflight;
  return snapshot(cache);
}

/** Sync cho code thuần (sau khi route đã await bản async); fallback env. */
export function peekRadarRuntimeConfig(): RadarRuntimeConfig {
  return cache?.config ?? envRadarConfig();
}

/**
 * Ghi đè một phần cấu hình; validate toàn bộ trước khi lưu.
 *
 * `unpin`: xoá các field khỏi DB để quay lại env fallback. Đây là cách duy nhất
 * bỏ một pin đã lưu, vì API không cho ghi giá trị `undefined`.
 */
export async function updateRadarRuntimeConfig(
  patch: Record<string, unknown>,
  updatedBy = "admin",
  unpin: readonly string[] = []
): Promise<RadarConfigSnapshot> {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new RadarConfigError("Payload phải là object { values }.");
  }

  // SSRF-GUARD: validate URL webhook ngay khi lưu config.
  if (Object.prototype.hasOwnProperty.call(patch, "alertWebhookUrl")) {
    const raw = patch.alertWebhookUrl;
    if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
      try {
        await assertPublicHttpUrl(String(raw).trim());
      } catch (error) {
        throw new RadarConfigError(
          error instanceof Error ? error.message : "Webhook URL không an toàn."
        );
      }
    }
  }
  const current = await readRadarRuntimeConfig();
  const values: Partial<RadarRuntimeConfig> = { ...current.stored };
  for (const [key, raw] of Object.entries(patch)) {
    if (!RADAR_CONFIG_FIELDS.some((field) => field.key === key)) {
      throw new RadarConfigError(`Tham số không hợp lệ: ${key}.`);
    }
    const spec = fieldSpec(key as keyof RadarRuntimeConfig);
    (values as Record<string, unknown>)[spec.key] = coerceFieldValue(spec, raw);
  }
  for (const key of unpin) {
    if (!RADAR_CONFIG_FIELDS.some((field) => field.key === key)) {
      throw new RadarConfigError(`Tham số không hợp lệ: ${key}.`);
    }
    delete (values as Record<string, unknown>)[key];
  }

  const { config, applied } = resolveRadarConfig({ values });
  const updatedAt = new Date().toISOString();
  const value = { values, updatedAt, updatedBy };

  await db
    .insert(appSettings)
    .values({ key: RADAR_CONFIG_KEY, value })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedAt: new Date() },
    });

  cache = {
    config,
    applied,
    stored: values,
    updatedAt,
    updatedBy,
    expires: Date.now() + RADAR_CONFIG_CACHE_MS,
  };
  return snapshot(cache);
}

/** Xoá cache (test hoặc sau khi sửa DB trực tiếp). */
export function invalidateRadarConfigCache(): void {
  cache = null;
}
