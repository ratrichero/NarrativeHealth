// CHAT-QUOTA-01 — per-client daily budget, backed by Postgres.
//
// The only cost control on public chat was 20 messages/minute per fingerprint.
// A single session could therefore run hundreds of tool-heavy turns a day, and
// every turn can cost four provider attempts. This adds a rolling DAILY budget
// per client key:
//
//  - soft (>= CHAT_QUOTA_SOFT_PCT of either budget): shorter answers, tools off;
//  - hard (turns or tokens exhausted): the turn is refused with a clear message
//    before any provider is called.
//
// Counters live in `chat_quota_usage` (migration 0049) so a pm2 restart or a
// second instance does not reset the budget. DB errors fail open (log warn)
// so a database blip cannot take chat down entirely.
//
// Tokens are estimated from the messages actually sent plus the answer, which
// is the same measure the context trimmer uses.

const DAY_MS = 86_400_000;

export type QuotaState = "ok" | "soft" | "hard";

interface DayUsage {
  turns: number;
  tokens: number;
  toolCalls: number;
}

export interface ChatQuotaStore {
  get(key: string, day: string): Promise<DayUsage | null>;
  add(key: string, day: string, delta: { turns: number; tokens: number; toolCalls: number }): Promise<void>;
  clear(key?: string): Promise<void>;
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function chatQuotaLimits(): { turnsPerDay: number; tokensPerDay: number; softPct: number } {
  return {
    turnsPerDay: numberEnv("CHAT_TURNS_PER_DAY", 80),
    tokensPerDay: numberEnv("CHAT_TOKENS_PER_DAY", 150_000),
    softPct: Math.min(100, Math.max(1, numberEnv("CHAT_QUOTA_SOFT_PCT", 80))),
  };
}

function dayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

interface QuotaRow {
  turns?: number | string;
  tokens?: number | string;
  tool_calls?: number | string;
}

function postgresStore(): ChatQuotaStore {
  return {
    async get(key, day) {
      // Import lazily so pure helpers/tests do not need the DB module.
      const [{ db }, { sql }] = await Promise.all([import("@/db"), import("drizzle-orm")]);
      const result = (await db.execute(sql`
        SELECT turns, tokens, tool_calls
        FROM chat_quota_usage
        WHERE quota_key = ${key} AND day = ${day}::date
        LIMIT 1
      `)) as unknown as { rows?: QuotaRow[] };
      const row = result.rows?.[0];
      if (!row) return null;
      return {
        turns: Number(row.turns ?? 0),
        tokens: Number(row.tokens ?? 0),
        toolCalls: Number(row.tool_calls ?? 0),
      };
    },
    async add(key, day, delta) {
      const [{ db }, { sql }] = await Promise.all([import("@/db"), import("drizzle-orm")]);
      await db.execute(sql`
        INSERT INTO chat_quota_usage (quota_key, day, turns, tokens, tool_calls, updated_at)
        VALUES (${key}, ${day}::date, ${delta.turns}, ${delta.tokens}, ${delta.toolCalls}, now())
        ON CONFLICT (quota_key, day) DO UPDATE SET
          turns = chat_quota_usage.turns + EXCLUDED.turns,
          tokens = chat_quota_usage.tokens + EXCLUDED.tokens,
          tool_calls = chat_quota_usage.tool_calls + EXCLUDED.tool_calls,
          updated_at = now()
      `);
    },
    async clear(key) {
      const [{ db }, { sql }] = await Promise.all([import("@/db"), import("drizzle-orm")]);
      if (key) {
        await db.execute(sql`DELETE FROM chat_quota_usage WHERE quota_key = ${key}`);
      } else {
        await db.execute(sql`DELETE FROM chat_quota_usage`);
      }
    },
  };
}

let store: ChatQuotaStore = postgresStore();

/** Test-only: swap the store; pass null to restore the Postgres store. */
export function _setChatQuotaStoreForTests(replacement: ChatQuotaStore | null): void {
  store = replacement ?? postgresStore();
}

/** Test-only convenience: clear usage via the active store. */
export async function _resetChatQuota(key?: string): Promise<void> {
  try {
    await store.clear(key);
  } catch {
    // table may not exist in a unit-test environment
  }
}

export interface ChatQuota {
  state: QuotaState;
  reason?: string;
  /** Output cap for this turn when soft (undefined → normal cap). */
  maxTokens?: number;
  /** False in soft mode: the turn must answer from context/cache only. */
  toolsAllowed: boolean;
  turns: number;
  tokens: number;
  limits: { turnsPerDay: number; tokensPerDay: number };
}

async function readUsage(key: string, day: string): Promise<DayUsage> {
  try {
    return (await store.get(key, day)) ?? { turns: 0, tokens: 0, toolCalls: 0 };
  } catch (error) {
    console.warn(
      "[CHAT-QUOTA] store unavailable, failing open:",
      error instanceof Error ? error.message : error
    );
    return { turns: 0, tokens: 0, toolCalls: 0 };
  }
}

export async function chatQuotaFor(key: string, now = Date.now()): Promise<ChatQuota> {
  const limits = chatQuotaLimits();
  const day = await readUsage(key, dayKey(now));
  const turnPct = (day.turns / limits.turnsPerDay) * 100;
  const tokenPct = (day.tokens / limits.tokensPerDay) * 100;

  if (day.turns >= limits.turnsPerDay || day.tokens >= limits.tokensPerDay) {
    return {
      state: "hard",
      reason: `phiên chat đã dùng hết hạn mức hôm nay (${day.turns}/${limits.turnsPerDay} lượt, ${Math.round(day.tokens / 1000)}k/${Math.round(limits.tokensPerDay / 1000)}k token)`,
      toolsAllowed: false,
      turns: day.turns,
      tokens: day.tokens,
      limits,
    };
  }

  if (turnPct >= limits.softPct || tokenPct >= limits.softPct) {
    return {
      state: "soft",
      reason: `gần hạn mức ngày (${Math.round(Math.max(turnPct, tokenPct))}%)`,
      maxTokens: 400,
      toolsAllowed: false,
      turns: day.turns,
      tokens: day.tokens,
      limits,
    };
  }

  return {
    state: "ok",
    toolsAllowed: true,
    turns: day.turns,
    tokens: day.tokens,
    limits,
  };
}

export async function recordChatQuota(
  key: string,
  input: { tokens?: number; toolCalls?: number; at?: number }
): Promise<void> {
  const day = dayKey(input.at ?? Date.now());
  try {
    await store.add(key, day, {
      turns: 1,
      tokens: Math.max(0, Math.round(input.tokens ?? 0)),
      toolCalls: Math.max(0, input.toolCalls ?? 0),
    });
  } catch (error) {
    console.warn(
      "[CHAT-QUOTA] failed to record usage:",
      error instanceof Error ? error.message : error
    );
  }
}

export const CHAT_QUOTA_DAY_MS = DAY_MS;
