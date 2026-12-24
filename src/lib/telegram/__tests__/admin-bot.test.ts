import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  ADMIN_REFRESH_CONFIRM_TTL_MS,
  formatCoinResult,
  formatNarrativeResult,
  formatTopResult,
  handleAdminMessage,
  isAdminChat,
  parseAdminChatIds,
  parseAdminCommand,
  resetPendingRefreshForTests,
  splitTelegramText,
  type AdminBotDeps,
} from "@/lib/telegram/admin-bot";
import { handleTelegramUpdate, createChatRateLimiter, type TelegramBotDeps } from "@/lib/radar/bot";
import type { RadarSubscriber } from "@/lib/radar/subscribers";

jest.mock("@/db", () => ({ db: {} }));

function message(text: string, chatId = "393504616") {
  return { chatId, threadId: 0, text };
}

function fakeDeps() {
  const status = jest.fn(async () => "status text");
  const p3 = jest.fn(async () => "p3 text");
  const logs = jest.fn(async () => "logs text");
  const tool = jest.fn(
    async (_name: string, _args: Record<string, unknown>): Promise<unknown> => ({
      symbol: "BTC",
      date: "2026-12-18",
      healthScore: 72.5,
      scoreChange: 3.1,
      signal: "HOLD",
      reason: "test",
      trendScore: 60,
      volumeScore: 55,
      momentumScore: 48,
      rsi14: 54,
      ema20: 65000,
      atr14: 1200,
      fundingRate: 0.0001,
      openInterest: 1000000,
    })
  );
  const ask = jest.fn(async (_q: string) => "câu trả lời");
  const startRefresh = jest.fn(async () => ({ ok: true, message: "đã gửi refresh" }));
  const reply = jest.fn(async (_chatId: string, _threadId: number, _text: string) => true);
  const deps: AdminBotDeps = { status, p3, logs, tool, ask, startRefresh, reply };
  return { deps, status, p3, logs, tool, ask, startRefresh, reply };
}

beforeEach(() => {
  resetPendingRefreshForTests();
});

describe("allowlist admin", () => {
  it("chỉ nhận chat ID số hợp lệ, bỏ trùng; rỗng = không ai là admin", () => {
    expect(parseAdminChatIds("393504616, 123, 393504616, abc, ")).toEqual(["393504616", "123"]);
    expect(parseAdminChatIds("")).toEqual([]);
    expect(isAdminChat("393504616", "")).toBe(false);
    expect(isAdminChat("393504616", "393504616")).toBe(true);
    expect(isAdminChat("999", "393504616")).toBe(false);
  });
});

describe("parseAdminCommand", () => {
  it("nhận lệnh và args, text thường → null", () => {
    expect(parseAdminCommand("/coin BTC")).toEqual({ command: "coin", args: "BTC" });
    expect(parseAdminCommand("/refresh@SomeBot confirm")).toEqual({
      command: "refresh",
      args: "confirm",
    });
    expect(parseAdminCommand("health của BTC?")).toBeNull();
  });
});

describe("splitTelegramText", () => {
  it("chia đoạn dài theo xuống dòng, không mất nội dung", () => {
    const text = Array.from({ length: 20 }, (_, i) => `dòng ${i} ${"x".repeat(40)}`).join("\n");
    const chunks = splitTelegramText(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 200)).toBe(true);
    expect(chunks.join("\n")).toBe(text);
  });
});

describe("format helpers", () => {
  it("hiển thị lỗi tool thay vì số liệu giả", () => {
    expect(formatCoinResult({ error: "Không tìm thấy coin 'XYZ'." }, null)).toContain(
      "Không tìm thấy"
    );
    expect(formatTopResult({ error: "db down" })).toContain("db down");
    expect(formatNarrativeResult({ error: "no data" })).toContain("no data");
  });

  it("format top + narrative", () => {
    const top = formatTopResult({
      date: "2026-12-18",
      topCoins: [{ symbol: "BTC", composite: 70.2, healthScore: 72, trend: 60, signal: "HOLD" }],
    });
    expect(top).toContain("1. BTC");
    expect(top).toContain("composite 70.2");
    const narr = formatNarrativeResult({
      narrative: "AI",
      date: "2026-12-18",
      healthScore: 60,
      scoreChange: 1,
      coinCount: 10,
      breadth: "6/10 coins đang tăng",
      topCoins: ["A", "B"],
    });
    expect(narr).toContain("🧩 AI");
    expect(narr).toContain("Top coins: A, B");
  });
});

describe("handleAdminMessage", () => {
  it("/help trả hướng dẫn", async () => {
    const { deps, reply } = fakeDeps();
    const res = await handleAdminMessage(message("/help"), deps);
    expect(res).toEqual({ handled: true, command: "help" });
    expect(String(reply.mock.calls[0][2])).toContain("/status");
    expect(String(reply.mock.calls[0][2])).toContain("/refresh");
  });

  it("/status /p3 /logs đọc đúng deps", async () => {
    const { deps, status, p3, logs, reply } = fakeDeps();
    await handleAdminMessage(message("/status"), deps);
    await handleAdminMessage(message("/p3"), deps);
    await handleAdminMessage(message("/logs"), deps);
    expect(status).toHaveBeenCalledTimes(1);
    expect(p3).toHaveBeenCalledTimes(1);
    expect(logs).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledTimes(3);
  });

  it("/coin thiếu symbol → hướng dẫn, không gọi tool", async () => {
    const { deps, tool, reply } = fakeDeps();
    await handleAdminMessage(message("/coin"), deps);
    expect(tool).not.toHaveBeenCalled();
    expect(String(reply.mock.calls[0][2])).toContain("/coin <SYMBOL>");
  });

  it("/coin gọi health + metrics, /narrative gọi narrative health", async () => {
    const { deps, tool, reply } = fakeDeps();
    await handleAdminMessage(message("/coin btc"), deps);
    expect(tool).toHaveBeenCalledWith("get_coin_health", { symbol: "BTC" });
    expect(tool).toHaveBeenCalledWith("get_coin_metrics", { symbol: "BTC" });
    expect(String(reply.mock.calls[0][2])).toContain("Health: 72.5");

    await handleAdminMessage(message("/narrative AI"), deps);
    expect(tool).toHaveBeenCalledWith("get_narrative_health", { name: "AI" });
  });

  it("/top gọi tool top recommendations", async () => {
    const { deps, tool } = fakeDeps();
    tool.mockResolvedValueOnce({
      date: "2026-12-18",
      topCoins: [{ symbol: "BTC", composite: 1, healthScore: 2, trend: 3, signal: "HOLD" }],
    });
    const res = await handleAdminMessage(message("/top"), deps);
    expect(res).toEqual({ handled: true, command: "top" });
    expect(tool).toHaveBeenCalledWith("get_top_recommendations", {});
  });

  it("câu hỏi tự do → ask LLM", async () => {
    const { deps, ask, reply } = fakeDeps();
    const res = await handleAdminMessage(message("health của BTC?"), deps);
    expect(res).toEqual({ handled: true, command: "ask" });
    expect(ask).toHaveBeenCalledWith("health của BTC?");
    expect(String(reply.mock.calls[0][2])).toBe("câu trả lời");
  });

  it("/refresh cần xác nhận 2 bước; confirm trong hạn mới gọi startRefresh", async () => {
    const { deps, startRefresh, reply } = fakeDeps();
    const t0 = 1_000_000;

    await handleAdminMessage(message("/refresh"), deps, t0);
    expect(startRefresh).not.toHaveBeenCalled();
    expect(String(reply.mock.calls[0][2])).toContain("/refresh confirm");

    await handleAdminMessage(message("/refresh confirm"), deps, t0 + 1000);
    expect(startRefresh).toHaveBeenCalledTimes(1);
    expect(String(reply.mock.calls[1][2])).toBe("đã gửi refresh");
  });

  it("/refresh confirm khi chưa xin hoặc đã hết hạn → không gọi startRefresh", async () => {
    const { deps, startRefresh, reply } = fakeDeps();
    await handleAdminMessage(message("/refresh confirm"), deps);
    expect(startRefresh).not.toHaveBeenCalled();
    expect(String(reply.mock.calls[0][2])).toContain("Không có yêu cầu refresh");

    const t0 = 1_000_000;
    await handleAdminMessage(message("/refresh"), deps, t0);
    await handleAdminMessage(
      message("/refresh confirm"),
      deps,
      t0 + ADMIN_REFRESH_CONFIRM_TTL_MS + 1
    );
    expect(startRefresh).not.toHaveBeenCalled();
  });

  it("/refresh cancel huỷ yêu cầu đang chờ", async () => {
    const { deps, startRefresh } = fakeDeps();
    await handleAdminMessage(message("/refresh"), deps);
    await handleAdminMessage(message("/refresh cancel"), deps);
    await handleAdminMessage(message("/refresh confirm"), deps);
    expect(startRefresh).not.toHaveBeenCalled();
  });

  it("lệnh lạ trả hướng dẫn, không gọi deps", async () => {
    const { deps, ask, reply } = fakeDeps();
    const res = await handleAdminMessage(message("/broadcast"), deps);
    expect(res).toEqual({ handled: true, command: "broadcast" });
    expect(ask).not.toHaveBeenCalled();
    expect(String(reply.mock.calls[0][2])).toContain("/help");
  });
});

describe("route admin trong handleTelegramUpdate", () => {
  const saved = process.env.TELEGRAM_ADMIN_CHAT_IDS;
  beforeEach(() => {
    process.env.TELEGRAM_ADMIN_CHAT_IDS = "393504616";
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.TELEGRAM_ADMIN_CHAT_IDS;
    else process.env.TELEGRAM_ADMIN_CHAT_IDS = saved;
  });

  function botDeps(): TelegramBotDeps {
    const subscriber = {
      id: 1,
      chatId: "393504616",
      threadId: 0,
      chatType: "private",
      title: "ratrichero",
      telegramUserId: "393504616",
      status: "ACTIVE",
      minScore: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    } as RadarSubscriber;
    return {
      upsert: jest.fn(async () => subscriber),
      stop: jest.fn(async () => subscriber),
      read: jest.fn(async () => null),
      setMinScore: jest.fn(async () => subscriber),
      clearMinScore: jest.fn(async () => subscriber),
      reply: jest.fn(async () => true),
    };
  }

  function update(text: string, chatId: number) {
    return {
      update_id: 5,
      message: {
        text,
        chat: { id: chatId, type: "private", username: "ratrichero" },
        from: { id: chatId },
      },
    };
  }

  it("DM admin đi đường admin bot, không đăng ký Radar subscriber", async () => {
    const b = botDeps();
    const a = fakeDeps();
    const res = await handleTelegramUpdate(
      update("/status", 393504616),
      b,
      createChatRateLimiter({ limit: 5 }),
      a.deps
    );
    expect(res).toEqual({ handled: true, command: "status" });
    expect(b.upsert).not.toHaveBeenCalled();
    expect(a.status).toHaveBeenCalledTimes(1);
  });

  it("bấm nút menu admin gửi callback_query → chạy đúng lệnh admin", async () => {
    const b = botDeps();
    const a = fakeDeps();
    const res = await handleTelegramUpdate(
      {
        update_id: 6,
        callback_query: {
          id: "cb-2",
          data: "admin:p3",
          from: { id: 393504616 },
          message: { chat: { id: 393504616, type: "private", username: "ratrichero" } },
        },
      },
      b,
      createChatRateLimiter({ limit: 5 }),
      a.deps
    );
    expect(res).toEqual({ handled: true, command: "p3" });
    expect(a.p3).toHaveBeenCalledTimes(1);
  });

  it("DM không nằm trong allowlist không được dùng bot admin", async () => {
    const b = botDeps();
    const a = fakeDeps();
    const res = await handleTelegramUpdate(
      update("health của BTC?", 111),
      b,
      createChatRateLimiter({ limit: 5 }),
      a.deps
    );
    expect(res.handled).toBe(false);
    expect(a.ask).not.toHaveBeenCalled();
  });
});
