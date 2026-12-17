// CHAT-QUOTA-01 — per-client daily budget (Postgres-backed, store swapped in tests).

import {
  _resetChatQuota,
  _setChatQuotaStoreForTests,
  chatQuotaFor,
  chatQuotaLimits,
  recordChatQuota,
} from "../quota";

function memoryStore() {
  const rows = new Map<string, { turns: number; tokens: number; toolCalls: number }>();
  return {
    rows,
    async get(key: string, day: string) {
      return rows.get(`${key}|${day}`) ?? null;
    },
    async add(key: string, day: string, delta: { turns: number; tokens: number; toolCalls: number }) {
      const k = `${key}|${day}`;
      const cur = rows.get(k) ?? { turns: 0, tokens: 0, toolCalls: 0 };
      rows.set(k, {
        turns: cur.turns + delta.turns,
        tokens: cur.tokens + delta.tokens,
        toolCalls: cur.toolCalls + delta.toolCalls,
      });
    },
    async clear(key?: string) {
      if (!key) rows.clear();
      else for (const k of [...rows.keys()]) if (k.startsWith(`${key}|`)) rows.delete(k);
    },
  };
}

describe("chat quota", () => {
  const original = { ...process.env };
  let store: ReturnType<typeof memoryStore>;

  beforeEach(() => {
    store = memoryStore();
    _setChatQuotaStoreForTests(store);
    process.env.CHAT_TURNS_PER_DAY = "10";
    process.env.CHAT_TOKENS_PER_DAY = "100000";
    process.env.CHAT_QUOTA_SOFT_PCT = "80";
  });

  afterEach(async () => {
    await _resetChatQuota();
    _setChatQuotaStoreForTests(null);
    process.env = { ...original };
  });

  it("starts ok with tools enabled", async () => {
    const quota = await chatQuotaFor("session-a");
    expect(quota.state).toBe("ok");
    expect(quota.toolsAllowed).toBe(true);
    expect(chatQuotaLimits()).toMatchObject({ turnsPerDay: 10, softPct: 80 });
  });

  it("softens at 80% (short answer, no tools), then refuses at the cap", async () => {
    for (let i = 0; i < 8; i++) await recordChatQuota("session-a", { tokens: 100 });
    const soft = await chatQuotaFor("session-a");
    expect(soft.state).toBe("soft");
    expect(soft.toolsAllowed).toBe(false);
    expect(soft.maxTokens).toBe(400);

    await recordChatQuota("session-a", { tokens: 100 });
    await recordChatQuota("session-a", { tokens: 100 });
    const hard = await chatQuotaFor("session-a");
    expect(hard.state).toBe("hard");
    expect(hard.reason).toContain("hạn mức");
  });

  it("counts tokens as well as turns", async () => {
    await recordChatQuota("session-b", { tokens: 99_000 });
    expect((await chatQuotaFor("session-b")).state).toBe("soft");
    await recordChatQuota("session-b", { tokens: 2_000 });
    expect((await chatQuotaFor("session-b")).state).toBe("hard");
  });

  it("keeps keys independent", async () => {
    for (let i = 0; i < 10; i++) await recordChatQuota("session-a", {});
    expect((await chatQuotaFor("session-a")).state).toBe("hard");
    expect((await chatQuotaFor("session-c")).state).toBe("ok");
  });

  it("resets the counter on a new day", async () => {
    const tomorrow = Date.now() + 86_400_000;
    await recordChatQuota("session-a", { tokens: 100 });
    expect((await chatQuotaFor("session-a", tomorrow)).turns).toBe(0);
  });

  it("fails open when the store throws", async () => {
    _setChatQuotaStoreForTests({
      async get() {
        throw new Error("db down");
      },
      async add() {
        throw new Error("db down");
      },
      async clear() {},
    });
    await expect(recordChatQuota("session-a", { tokens: 100 })).resolves.toBeUndefined();
    expect((await chatQuotaFor("session-a")).state).toBe("ok");
  });
});
