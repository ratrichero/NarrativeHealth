// Cấu hình kênh Telegram của Radar — dùng chung cho env fallback
// (`RADAR_TELEGRAM_TARGETS`) và cấu hình runtime trong `app_settings`.
//
// Env nhận hai dạng (giữ nguyên hành vi cũ):
//   RADAR_TELEGRAM_TARGETS='[{"chatId":"-1001","label":"public"}]'
//   RADAR_TELEGRAM_TARGETS='-1001,-1002:42,123456789'
//
// DB lưu mảng target đã chuẩn hoá; entry hỏng bị bỏ khi đọc từ env/DB cũ, còn
// khi admin lưu thì `coerceRadarTelegramTargets` từ chối entry hỏng để không
// âm thầm mất kênh.

export const RADAR_TELEGRAM_TARGETS_ENV = "RADAR_TELEGRAM_TARGETS";

/** Trần số kênh tĩnh để một payload admin không phình vô hạn. */
export const MAX_RADAR_TELEGRAM_TARGETS = 50;

/** Ba tier của alert Radar, theo thứ tự ưu tiên (trùng với alerts.ts). */
export const RADAR_TELEGRAM_TIERS = ["URGENT", "ACTIONABLE", "WATCH"] as const;
export type RadarTelegramTier = (typeof RADAR_TELEGRAM_TIERS)[number];

/**
 * R2: mặc định Telegram chỉ nhận URGENT + ACTIONABLE. WATCH đi webhook/digest.
 * Target muốn nhận WATCH phải khai báo `tiers` tường minh.
 */
export const DEFAULT_RADAR_TELEGRAM_TIERS: readonly RadarTelegramTier[] = [
  "URGENT",
  "ACTIONABLE",
];

export interface RadarTelegramTarget {
  chatId: string;
  /** Topic trong group forum (`message_thread_id`). */
  threadId?: number;
  /** Nhãn để đọc log/config — không vào nội dung tin. */
  label?: string;
  /** Ngưỡng score riêng cho kênh này; thiếu thì dùng alertMinScore chung. */
  minScore?: number;
  /** Các tier được gửi tới kênh này; thiếu = mặc định URGENT + ACTIONABLE. */
  tiers?: RadarTelegramTier[];
}

function parseTelegramTiers(raw: unknown): RadarTelegramTier[] | undefined {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const present = new Set(
    list
      .map((value) => String(value).trim().toUpperCase())
      .filter((value): value is RadarTelegramTier =>
        (RADAR_TELEGRAM_TIERS as readonly string[]).includes(value)
      )
  );
  const tiers = RADAR_TELEGRAM_TIERS.filter((tier) => present.has(tier));
  return tiers.length > 0 ? [...tiers] : undefined;
}

function parseTelegramTarget(entry: unknown): RadarTelegramTarget | null {
  if (typeof entry === "string") {
    const [chatId, threadId] = entry.split(":").map((part) => part.trim());
    return parseTelegramTarget({ chatId, threadId });
  }
  if (!entry || typeof entry !== "object") return null;

  const raw = entry as Record<string, unknown>;
  const chatId = String(raw.chatId ?? raw.chat_id ?? "").trim();
  if (!/^-?\d{1,20}$/.test(chatId)) return null;

  const rawThread = raw.threadId ?? raw.thread_id ?? raw.message_thread_id;
  const thread =
    rawThread === undefined || rawThread === null || rawThread === ""
      ? NaN
      : Number(rawThread);
  const threadId = Number.isInteger(thread) && thread > 0 ? thread : undefined;

  const rawLabel = raw.label;
  const label =
    typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim().slice(0, 80) : undefined;

  const rawScore = raw.minScore ?? raw.min_score;
  const score =
    rawScore === undefined || rawScore === null || rawScore === "" ? NaN : Number(rawScore);
  const minScore =
    Number.isFinite(score) && score >= 0 && score <= 100 ? Math.round(score) : undefined;

  const tiers = parseTelegramTiers(raw.tiers ?? raw.tier);

  return {
    chatId,
    ...(threadId !== undefined ? { threadId } : {}),
    ...(label ? { label } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(tiers !== undefined ? { tiers } : {}),
  };
}

/** Chuẩn hoá danh sách target; entry hỏng bị bỏ, trùng chat+topic bị gộp. */
export function normalizeRadarTelegramTargets(entries: unknown[]): RadarTelegramTarget[] {
  const seen = new Set<string>();
  const targets: RadarTelegramTarget[] = [];
  for (const entry of entries) {
    const target = parseTelegramTarget(entry);
    if (!target) continue;
    const key = `${target.chatId}:${target.threadId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
    if (targets.length >= MAX_RADAR_TELEGRAM_TARGETS) break;
  }
  return targets;
}

export type RadarTelegramTargetsEnvStatus = "unset" | "valid" | "partial" | "invalid";

export interface RadarTelegramTargetsInspection {
  targets: RadarTelegramTarget[];
  configured: boolean;
  status: RadarTelegramTargetsEnvStatus;
  validTargets: number;
  invalidEntries: number;
  warning: string | null;
}

export interface RadarTelegramTargetsConfigStatus
  extends Omit<RadarTelegramTargetsInspection, "targets"> {
  env: string;
}

/** Soi env (không log) để dùng chung cho parser và `/api/health`. */
export function inspectRadarTelegramTargets(
  raw: string | null | undefined
): RadarTelegramTargetsInspection {
  const value = raw?.trim();
  if (!value) {
    return {
      targets: [],
      configured: false,
      status: "unset",
      validTargets: 0,
      invalidEntries: 0,
      warning: null,
    };
  }

  let entries: unknown[] = [];
  let malformed = false;
  if (value.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) entries = parsed;
      else malformed = true;
    } catch {
      malformed = true;
    }
  } else {
    entries = value
      .split(/[,;\n]+/)
      .map((part) => part.trim())
      .filter(Boolean);
  }

  const seen = new Set<string>();
  const targets: RadarTelegramTarget[] = [];
  let invalid = 0;
  for (const entry of entries) {
    const target = parseTelegramTarget(entry);
    if (!target) {
      invalid += 1;
      continue;
    }
    const key = `${target.chatId}:${target.threadId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (targets.length < MAX_RADAR_TELEGRAM_TARGETS) targets.push(target);
  }

  const validTargets = targets.length;
  if (validTargets === 0) invalid = Math.max(invalid + (malformed ? 1 : 0), 1);
  const status: RadarTelegramTargetsEnvStatus =
    validTargets === 0 ? "invalid" : invalid > 0 ? "partial" : "valid";

  let warning: string | null = null;
  if (status === "invalid") {
    warning =
      `[RADAR-TG] ${RADAR_TELEGRAM_TARGETS_ENV} có giá trị nhưng không có chatId hợp lệ; bỏ qua. ` +
      `Dùng dạng [{"chatId":"-1001234567890"}] hoặc -1001234567890[:threadId].`;
  } else if (status === "partial") {
    warning =
      `[RADAR-TG] ${RADAR_TELEGRAM_TARGETS_ENV} có cả target hợp lệ và target không hợp lệ; ` +
      `bỏ qua ${invalid} target sai, vẫn dùng ${validTargets} target đúng. ` +
      `Kiểm tra chatId (dạng số, ví dụ -1001234567890).`;
  }

  return {
    targets,
    configured: true,
    status,
    validTargets,
    invalidEntries: invalid,
    warning,
  };
}

/** Trạng thái env cho `/api/health` (không log, không lộ chatId). */
export function readRadarTelegramTargetsEnvStatus(
  raw: string | null | undefined = process.env[RADAR_TELEGRAM_TARGETS_ENV]
): RadarTelegramTargetsConfigStatus {
  const report = inspectRadarTelegramTargets(raw);
  return {
    env: RADAR_TELEGRAM_TARGETS_ENV,
    configured: report.configured,
    status: report.status,
    validTargets: report.validTargets,
    invalidEntries: report.invalidEntries,
    warning: report.warning,
  };
}

/** Parse env (JSON array hoặc danh sách gọn). Rỗng/hỏng → [] như trước. */
export function parseRadarTelegramTargets(
  raw: string | null | undefined
): RadarTelegramTarget[] {
  const report = inspectRadarTelegramTargets(raw);
  if (report.warning) console.warn(report.warning);
  return report.targets;
}

/**
 * Ép giá trị admin nhập (mảng hoặc chuỗi JSON) thành target hợp lệ.
 * Khác parser env: entry hỏng/trùng bị coi là lỗi thay vì bỏ im lặng.
 */
export function coerceRadarTelegramTargets(
  raw: unknown,
  label = "Kênh Telegram"
): RadarTelegramTarget[] {
  if (raw === null || raw === undefined || raw === "") return [];

  let entries: unknown[];
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    if (!text.startsWith("[")) {
      const parsed = parseRadarTelegramTargets(text);
      if (parsed.length === 0) {
        throw new Error(`${label}: không có chatId hợp lệ.`);
      }
      return parsed;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`${label}: JSON không hợp lệ.`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${label}: phải là mảng target.`);
    entries = parsed;
  } else if (Array.isArray(raw)) {
    entries = raw;
  } else {
    throw new Error(`${label}: phải là mảng target.`);
  }

  if (entries.length > MAX_RADAR_TELEGRAM_TARGETS) {
    throw new Error(`${label}: tối đa ${MAX_RADAR_TELEGRAM_TARGETS} kênh.`);
  }
  const targets = normalizeRadarTelegramTargets(entries);
  if (targets.length !== entries.length) {
    throw new Error(`${label}: có entry không hợp lệ hoặc trùng chat+topic.`);
  }
  return targets;
}

/** Gộp target tĩnh (DB/env) với subscriber, bỏ trùng theo chat+topic. */
export function mergeRadarTelegramTargets(
  ...groups: RadarTelegramTarget[][]
): RadarTelegramTarget[] {
  const seen = new Set<string>();
  const merged: RadarTelegramTarget[] = [];
  for (const group of groups) {
    for (const target of group) {
      const key = `${target.chatId}:${target.threadId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(target);
    }
  }
  return merged;
}

/** Subscriber tối thiểu để dựng target — tách khỏi row DB cho dễ test. */
export interface RadarSubscriberTargetSource {
  id: number;
  chatId: string;
  threadId: number;
  minScore: number | null;
  status: string;
}

/**
 * RADAR-TG P4: kênh đích = target tĩnh (DB/env) + subscriber ACTIVE. Dedupe
 * theo chat+topic; target tĩnh đứng trước nên thắng khi trùng (giữ label/
 * ngưỡng cấu hình tay). "ACTIVE" được lọc lại ở đây dù DB đã lọc.
 */
export function buildRadarTelegramTargets(
  staticTargets: RadarTelegramTarget[],
  subscribers: RadarSubscriberTargetSource[]
): RadarTelegramTarget[] {
  const subscriberTargets: RadarTelegramTarget[] = subscribers
    .filter((subscriber) => subscriber.status === "ACTIVE")
    .map((subscriber) => ({
      chatId: subscriber.chatId,
      ...(subscriber.threadId > 0 ? { threadId: subscriber.threadId } : {}),
      label: `subscriber:${subscriber.id}`,
      ...(subscriber.minScore !== null ? { minScore: subscriber.minScore } : {}),
    }));
  return mergeRadarTelegramTargets(staticTargets, subscriberTargets);
}

export interface RadarTelegramSelectionOptions {
  /** Tier của alert; thiếu thì giữ hành vi cũ (không lọc tier). */
  tier?: RadarTelegramTier;
  /** Tier bị khoá vì precision đo đủ mẫu nhưng dưới 50% (R2). */
  suppressedTiers?: ReadonlySet<string> | readonly string[];
  /** Bỏ qua `minScore` của target (state alert thiếu score cũ). */
  ignoreScore?: boolean;
  /** Luôn gửi mọi target, bỏ mọi cổng (invalidation). */
  always?: boolean;
}

function tierSuppressed(
  suppressed: ReadonlySet<string> | readonly string[] | undefined,
  tier: string
): boolean {
  if (!suppressed) return false;
  return Array.isArray(suppressed)
    ? suppressed.includes(tier)
    : (suppressed as ReadonlySet<string>).has(tier);
}

/**
 * Ngưỡng riêng của từng target lọc theo score của row, tier được phép của
 * target (mặc định URGENT + ACTIONABLE) và precision gate. `always` dùng cho
 * cảnh báo invalidation — luôn gửi, không bị cổng nào chặn.
 */
export function selectRadarTelegramTargets(
  targets: RadarTelegramTarget[],
  score: number,
  options: RadarTelegramSelectionOptions = {}
): RadarTelegramTarget[] {
  if (options.always) return [...targets];
  const tier = options.tier;
  return targets.filter((target) => {
    if (!options.ignoreScore && target.minScore !== undefined && score < target.minScore) {
      return false;
    }
    if (!tier) return true;
    if (tierSuppressed(options.suppressedTiers, tier)) return false;
    const allowed = target.tiers ?? DEFAULT_RADAR_TELEGRAM_TIERS;
    return allowed.includes(tier);
  });
}

/**
 * So sánh không phụ thuộc thứ tự field/thứ tự kênh — dùng cho UI biết giá
 * trị có trùng env hay không (trùng thì bỏ ghim thay vì ghi DB).
 */
export function canonicalRadarTelegramTargets(targets: RadarTelegramTarget[]): string {
  return JSON.stringify(
    [...targets]
      .sort((a, b) =>
        `${a.chatId}:${a.threadId ?? ""}`.localeCompare(`${b.chatId}:${b.threadId ?? ""}`)
      )
      .map((target) => ({
        chatId: target.chatId,
        ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
        ...(target.label ? { label: target.label } : {}),
        ...(target.minScore !== undefined ? { minScore: target.minScore } : {}),
        ...(target.tiers !== undefined ? { tiers: target.tiers } : {}),
      }))
  );
}
