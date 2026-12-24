import {
  alertKey,
  buildClusterAlertButtons,
  buildClusterAlertHtml,
  buildClusterAlertText,
  buildClusterDeliveries,
  buildClusterDigestHtml,
  buildClusterWebhookPayload,
  buildRadarAlertButtons,
  buildRadarAlertHtml,
  buildRadarDigestHtml,
  buildRadarAlertText,
  buildRadarTelegramTargets,
  buildStateAlertButtons,
  buildStateAlertHtml,
  dedupeClusterEvents,
  CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY,
  CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS,
  planClusterAutoTune,
  isClusterCooling,
  selectClusterTelegramEvents,
  buildRadarWebhookPayload,
  catalystAlertKey,
  clusterAlertKey,
  countAlertConfirmations,
  passesTelegramConfirmationGate,
  dispatchClusterAlerts,
  dispatchRadarAlerts,
  dispatchStateAlerts,
  parseRadarTelegramTargets,
  radarSetupLevels,
  entryZoneState,
  isInvalidated,
  isSymbolQuiet,
  pruneQuietEntries,
  quietKeyForSymbol,
  RADAR_QUIET_SENT_KEY,
  selectAlertCandidates,
  selectRadarTelegramTargets,
  selectAlertRows,
  selectClusterAlertEvents,
  selectCooldownRows,
  selectStateAlerts,
  stateAlertKey,
  type AlertOptions,
  type ClusterAlertDeps,
  type ClusterAutoTuneState,
  type RadarSubscriberTargetSource,
  type RadarTelegramTarget,
  type SentAlert,
  type StateAlertDeps,
  type StateAlertInput,
} from "@/lib/market/alerts";
import type { ClusterEvent } from "@/lib/market/cluster-history";
import { clusterAlertEventKey } from "@/lib/market/cluster-alert-outcome";
import type { RadarRow, RadarMarketContext } from "@/lib/market/radar";
import type { CatalystFact } from "@/lib/catalyst/types";
import {
  drainRadarAlertOutbox,
  enqueueRadarOutbox,
  type RadarOutboxDelivery,
} from "@/lib/market/alert-outbox";
import { readActiveRadarSubscribers } from "@/lib/radar/subscribers";
import {
  peekRadarRuntimeConfig,
  readRadarRuntimeConfig,
  updateRadarRuntimeConfig,
  type RadarRuntimeConfig,
} from "@/lib/settings/radar-config";
import { readAlertPrecision } from "@/lib/market/alert-precision";

jest.mock("@/lib/market/alert-precision", () => ({
  readAlertPrecision: jest.fn(async () => ({ windowDays: 30, cells: [], coverage: [] })),
  suppressedTelegramTiers: (summary: {
    cells?: Array<{ tier: string; reliable: boolean; belowCoinFlip: boolean }>;
  } | null) => {
    const set = new Set<string>();
    for (const cell of summary?.cells ?? []) {
      if (cell.reliable && cell.belowCoinFlip) set.add(cell.tier);
    }
    return set;
  },
}));

// alerts.ts kéo theo @/db (app_settings) — test thuần, không cần DATABASE_URL.
// Chain tối thiểu để readSent() trả [] và writeSent() không ném lỗi.
jest.mock("@/db", () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => [],
    insert: () => chain,
    values: () => chain,
    onConflictDoUpdate: async () => undefined,
  };
  return { db: chain };
});

// dispatchRadarAlerts tự no-op ở NODE_ENV=test nên test hạ NODE_ENV xuống
// "production"; các kênh ngoài (runtime config, subscriber, outbox) được mock để
// chỉ kiểm tra delivery nào được dựng cho từng lane.
jest.mock("@/lib/settings/radar-config", () => ({
  readRadarRuntimeConfig: jest.fn(async () => ({})),
  updateRadarRuntimeConfig: jest.fn(async () => ({})),
  peekRadarRuntimeConfig: jest.fn(() => ({
    alertMinScore: 75,
    alertMinEntry: 50,
    alertMaxImpulseHours: 12,
    alertCooldownHours: 6,
    alertWebhookUrl: null,
    telegramTargets: [],
  })),
}));

jest.mock("@/lib/radar/subscribers", () => ({
  readActiveRadarSubscribers: jest.fn(async () => []),
}));

// Test hạ NODE_ENV=production để chạy dispatch; safeFetch thật sẽ resolve DNS
// của host giả hook.test và từ chối (đúng hành vi production). Ở đây chỉ cần
// kiểm tra digest gọi fetch với URL/payload đúng, nên cho safeFetch đi thẳng
// xuống global fetch để spy bắt được.
jest.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
}));

jest.mock("@/lib/market/alert-outbox", () => ({
  RADAR_ALERTS_SENT_KEY: "radar.alerts.sent",
  RADAR_CLUSTER_ALERTS_SENT_KEY: "radar.alerts.clusters.sent",
  RADAR_STATE_ALERTS_SENT_KEY: "radar.alerts.invalidations.sent",
  enqueueRadarOutbox: jest.fn(async (deliveries: unknown[]) => deliveries.length),
  drainRadarAlertOutbox: jest.fn(async () => ({ sent: 0, failed: 0, pending: 0 })),
}));

const opts: AlertOptions = {
  minScore: 75,
  minEntryQuality: 50,
  maxImpulseAgeHours: 12,
  cooldownHours: 6,
};

function row(overrides: Partial<RadarRow>): RadarRow {
  return {
    symbol: "ALT",
    pair: "ALTUSDT",
    bias: "continuation",
    score: 80,
    entryQuality: 70,
    impulseAgeHours: 3,
    price: 1,
    changePct: 5,
    label: "Tiếp diễn tăng",
    ...overrides,
  } as unknown as RadarRow;
}

function fact(n: number, overrides: Partial<CatalystFact> = {}): CatalystFact {
  return {
    externalId: `ann-${n}`,
    type: "LISTING",
    source: "BINANCE_ANNOUNCEMENT",
    title: `Binance will list ARB (${n})`,
    sourceUrl: `https://www.binance.com/en/support/announcement/ann-${n}`,
    symbols: ["ARB"],
    publishedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const market = { regime: "risk_on", btcChangePct: 1.2 } as unknown as RadarMarketContext;

function sub(
  overrides: Partial<RadarSubscriberTargetSource> & { id: number; chatId: string }
): RadarSubscriberTargetSource {
  return { threadId: 0, minScore: null, status: "ACTIVE", ...overrides };
}

describe("buildRadarTelegramTargets", () => {
  it("gộp env + subscriber ACTIVE, dedupe theo chat+topic (env thắng)", () => {
    const env: RadarTelegramTarget[] = [
      { chatId: "-100111", label: "env-main", minScore: 70 },
      { chatId: "-100999", threadId: 7, label: "env-topic" },
    ];

    const targets = buildRadarTelegramTargets(env, [
      sub({ id: 1, chatId: "-100111" }), // trùng env (không topic) → bỏ
      sub({ id: 2, chatId: "-100222", threadId: 42, minScore: 85 }),
      sub({ id: 3, chatId: "-100333", status: "STOPPED" }), // đã /stop → không nhận
    ]);

    expect(targets).toEqual([
      { chatId: "-100111", label: "env-main", minScore: 70 },
      { chatId: "-100999", threadId: 7, label: "env-topic" },
      { chatId: "-100222", threadId: 42, label: "subscriber:2", minScore: 85 },
    ]);
  });

  it("cùng chat nhưng khác topic là hai kênh riêng", () => {
    const targets = buildRadarTelegramTargets(
      [{ chatId: "-100111", threadId: 7 }],
      [sub({ id: 9, chatId: "-100111" }), sub({ id: 10, chatId: "-100111", threadId: 7 })]
    );

    expect(targets.map((t) => `${t.chatId}:${t.threadId ?? ""}`)).toEqual([
      "-100111:7",
      "-100111:",
    ]);
  });
});

describe("selectRadarTelegramTargets", () => {
  const targets = buildRadarTelegramTargets(
    [{ chatId: "-100111", label: "env-public", minScore: 75 }],
    [
      sub({ id: 2, chatId: "-100222", threadId: 42, minScore: 85 }),
      sub({ id: 4, chatId: "-100444" }),
    ]
  );

  it("minScore riêng của subscriber lọc đúng ngưỡng score của row", () => {
    expect(selectRadarTelegramTargets(targets, 74).map((t) => t.chatId)).toEqual(["-100444"]);
    expect(selectRadarTelegramTargets(targets, 75).map((t) => t.chatId)).toEqual([
      "-100111",
      "-100444",
    ]);
    expect(selectRadarTelegramTargets(targets, 85).map((t) => t.chatId)).toEqual([
      "-100111",
      "-100222",
      "-100444",
    ]);
  });

  it("target không có ngưỡng riêng luôn nhận", () => {
    expect(selectRadarTelegramTargets([{ chatId: "-1" }], 0)).toEqual([{ chatId: "-1" }]);
  });

  it("R2: mặc định chỉ URGENT + ACTIONABLE; WATCH cần khai báo tiers tường minh", () => {
    const list: RadarTelegramTarget[] = [
      { chatId: "-1" },
      { chatId: "-2", tiers: ["WATCH"] },
      { chatId: "-3", tiers: ["URGENT"] },
    ];
    expect(selectRadarTelegramTargets(list, 80, { tier: "WATCH" }).map((t) => t.chatId)).toEqual([
      "-2",
    ]);
    expect(
      selectRadarTelegramTargets(list, 80, { tier: "ACTIONABLE" }).map((t) => t.chatId)
    ).toEqual(["-1"]);
    expect(selectRadarTelegramTargets(list, 80, { tier: "URGENT" }).map((t) => t.chatId)).toEqual([
      "-1",
      "-3",
    ]);
  });

  it("R2: tier bị precision khoá không tới được target; always bỏ mọi cổng", () => {
    const list: RadarTelegramTarget[] = [{ chatId: "-1", minScore: 90 }];
    expect(
      selectRadarTelegramTargets(list, 80, {
        tier: "ACTIONABLE",
        suppressedTiers: new Set(["ACTIONABLE"]),
      })
    ).toEqual([]);
    expect(
      selectRadarTelegramTargets(list, 10, {
        tier: "URGENT",
        suppressedTiers: ["URGENT"],
        always: true,
      }).map((t) => t.chatId)
    ).toEqual(["-1"]);
  });
});

describe("selectAlertRows", () => {
  it("chọn tín hiệu đủ score/freshness và impulse còn mới", () => {
    const selected = selectAlertRows(
      [
        row({ symbol: "AAA" }),
        row({ symbol: "BBB", score: 60 }),
        row({ symbol: "CCC", entryQuality: 20 }),
        row({ symbol: "DDD", impulseAgeHours: 20 }),
        row({ symbol: "EEE", bias: "neutral" }),
      ],
      new Set(),
      "2026-01-01",
      opts
    );
    expect(selected.map((r) => r.symbol)).toEqual(["AAA"]);
  });

  it("dedupe theo symbol+bias+ngày", () => {
    const selected = selectAlertRows(
      [row({ symbol: "AAA" }), row({ symbol: "BBB" })],
      new Set(["AAA|continuation|2026-01-01"]),
      "2026-01-01",
      opts
    );
    expect(selected.map((r) => r.symbol)).toEqual(["BBB"]);
  });

  it("cho phép impulse null (coin không có dữ liệu 1h) nhưng vẫn qua ngưỡng", () => {
    const selected = selectAlertRows([row({ symbol: "AAA", impulseAgeHours: null })], new Set(), "2026-01-01", opts);
    expect(selected).toHaveLength(1);
  });
});

describe("selectCooldownRows", () => {
  it("chặn cùng symbol trong 6 giờ nhưng vẫn gửi symbol khác", () => {
    const now = Date.parse("2026-01-02T06:00:00.000Z");
    const sent: SentAlert[] = [
      {
        // Key của ngày hôm trước để chứng minh cooldown tự chặn, không nhờ dedupe ngày.
        key: alertKey(row({ symbol: "AAA" }), "2026-01-01"),
        at: "2026-01-02T01:00:00.000Z",
        symbol: "AAA",
      },
    ];

    const selected = selectCooldownRows(
      [row({ symbol: "AAA" }), row({ symbol: "BBB" })],
      sent,
      "2026-01-02",
      opts,
      now
    );
    expect(selected.map((item) => item.symbol)).toEqual(["BBB"]);
  });

  it("cho gửi lại sau khi hết 6 giờ cooldown", () => {
    const now = Date.parse("2026-01-02T06:00:00.000Z");
    const sent: SentAlert[] = [
      {
        key: alertKey(row({ symbol: "AAA" }), "2026-01-01"),
        at: "2026-01-01T23:00:00.000Z",
        symbol: "AAA",
      },
    ];

    const selected = selectCooldownRows(
      [row({ symbol: "AAA" })],
      sent,
      "2026-01-02",
      opts,
      now
    );
    expect(selected.map((item) => item.symbol)).toEqual(["AAA"]);
  });
});

const clusterEvent: ClusterEvent = {
  type: "leader-change",
  at: "2026-01-01T00:00:00.000Z",
  side: "gainer",
  clusterId: "cluster-abc",
  label: "AI",
  size: 3,
  leader: "RNDR",
  previousLeader: "FET",
  avgChangePct: 4,
  previousAvgChangePct: 2,
  direction: "up",
  members: ["RNDR", "FET", "TAO"],
};

describe("selectClusterAlertEvents", () => {
  it("gửi event mới và dedupe theo side+cluster+event+ngày", () => {
    const day = "2026-01-01";
    expect(selectClusterAlertEvents([clusterEvent], new Set(), day)).toHaveLength(1);
    expect(
      selectClusterAlertEvents([clusterEvent], new Set([clusterAlertKey(clusterEvent, day)]), day)
    ).toHaveLength(0);
    expect(
      selectClusterAlertEvents([clusterEvent], new Set(), "2026-01-02")
    ).toHaveLength(1);
  });

  it("bỏ cụm nhỏ (<3 coin) hoặc biên độ nhỏ (<3%)", () => {
    const day = "2026-01-01";
    const small = { ...clusterEvent, clusterId: "small", size: 2, members: ["DOGE", "TAO"] };
    const flat = { ...clusterEvent, clusterId: "flat", avgChangePct: 1.02 };
    expect(selectClusterAlertEvents([small, flat], new Set(), day)).toHaveLength(0);
  });
});

describe("selectAlertCandidates (catalyst-driven outlier)", () => {
  const facts = [fact(1), fact(2), fact(3), fact(4)];

  it("kèm tối đa 3 fact và dedupe theo symbol + externalId", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", catalystTriggered: true })],
      new Set(),
      new Set(),
      "2026-01-01",
      opts,
      () => facts
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0].facts).toHaveLength(3);
    expect(candidates[0].key).toBe(catalystAlertKey("ARB", "ann-1"));
    expect(candidates[0].key).toBe("catalyst|ARB|ann-1");
  });

  it("cùng externalId đã báo → không gửi lại dù announcement sync 5 phút/lần", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", catalystTriggered: true })],
      new Set([catalystAlertKey("ARB", "ann-1")]),
      new Set(),
      "2026-01-01",
      opts,
      () => facts
    );
    expect(candidates).toEqual([]);
  });

  it("fact mới (externalId khác) vẫn báo dù key symbol+bias+ngày đã ghi", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", catalystTriggered: true })],
      new Set(["ARB|continuation|2026-01-01"]),
      new Set(),
      "2026-01-01",
      opts,
      () => facts
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].key).toBe("catalyst|ARB|ann-1");
  });

  it("cooldown theo symbol vẫn chặn alert catalyst", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", catalystTriggered: true })],
      new Set(),
      new Set(["ARB"]),
      "2026-01-01",
      opts,
      () => facts
    );
    expect(candidates).toEqual([]);
  });

  it("row không trigger catalyst → dedupe ngày như cũ, không kèm fact", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", catalystTriggered: false })],
      new Set(),
      new Set(),
      "2026-01-01",
      opts,
      () => facts
    );
    expect(candidates[0].facts).toEqual([]);
    expect(candidates[0].key).toBe("ARB|continuation|2026-01-01");
  });

  it("chưa đạt ngưỡng alert thì không gửi dù có catalyst", () => {
    const candidates = selectAlertCandidates(
      [row({ symbol: "ARB", score: 60, catalystTriggered: true })],
      new Set(),
      new Set(),
      "2026-01-01",
      opts,
      () => facts
    );
    expect(candidates).toEqual([]);
  });
});

describe("buildRadarAlertText", () => {
  it("kèm 1–3 fact có link nguồn khi là catalyst-driven", () => {
    const text = buildRadarAlertText(
      row({ symbol: "ARB", catalystTriggered: true }),
      market,
      [fact(1), fact(2), fact(3), fact(4)]
    );

    expect(text).toContain("[Radar · catalyst] LONG watch $ARB");
    expect(text).toContain("Catalyst (3 fact còn trong cửa sổ):");
    expect(text).toContain("[LISTING] Binance will list ARB (1)");
    expect(text).toContain("https://www.binance.com/en/support/announcement/ann-1");
    expect(text).not.toContain("ann-4");
  });

  it("không có fact → text như alert radar thường", () => {
    const text = buildRadarAlertText(row({ symbol: "ALT" }), market, []);
    expect(text).toContain("[Radar] LONG watch $ALT");
    expect(text).not.toContain("Catalyst");
  });
});

// ─── RADAR-TG: Telegram nhiều chat/topic + HTML + deep link ───────────────

describe("parseRadarTelegramTargets", () => {
  it("đọc JSON nhiều đích: kênh công khai, topic group trả phí, DM admin", () => {
    const targets = parseRadarTelegramTargets(
      JSON.stringify([
        { chatId: "-100111", label: "public" },
        { chatId: -100222, threadId: "42", label: "paid", minScore: 80 },
        "123456789",
      ])
    );

    expect(targets).toEqual([
      { chatId: "-100111", label: "public" },
      { chatId: "-100222", threadId: 42, label: "paid", minScore: 80 },
      { chatId: "123456789" },
    ]);
  });

  it("R2: chuẩn hoá tiers (chữ hoa, bỏ tier lạ/trùng, giữ thứ tự ưu tiên); toàn lạ → bỏ", () => {
    expect(
      parseRadarTelegramTargets(
        JSON.stringify([
          { chatId: "-1", tiers: ["watch", "URGENT", "WATCH", "bogus"] },
          { chatId: "-2", tiers: ["bogus"] },
        ])
      )
    ).toEqual([{ chatId: "-1", tiers: ["URGENT", "WATCH"] }, { chatId: "-2" }]);
  });

  it("nhận danh sách gọn chatId[:threadId] và bỏ entry hỏng", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(parseRadarTelegramTargets("-1001, -1002:7 ; admin")).toEqual([
        { chatId: "-1001" },
        { chatId: "-1002", threadId: 7 },
      ]);
      // Có cả target đúng lẫn sai: vẫn dùng target đúng nhưng phải cảnh báo.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("target hợp lệ và target không hợp lệ");
      expect(String(warn.mock.calls[0][0])).toContain("1 target sai");
      expect(String(warn.mock.calls[0][0])).toContain("2 target đúng");
    } finally {
      warn.mockRestore();
    }
  });

  it("có cả target đúng lẫn sai trong JSON → giữ target đúng và cảnh báo partial", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(
        parseRadarTelegramTargets(
          JSON.stringify([
            { chatId: "-100111", label: "public" },
            { chatId: "-100...", label: "bad" },
          ])
        )
      ).toEqual([{ chatId: "-100111", label: "public" }]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("RADAR_TELEGRAM_TARGETS");
      expect(String(warn.mock.calls[0][0])).toContain("vẫn dùng 1 target đúng");
    } finally {
      warn.mockRestore();
    }
  });

  it("gộp trùng chat+topic và bỏ minScore ngoài 0–100", () => {
    expect(
      parseRadarTelegramTargets(
        JSON.stringify([
          { chatId: "-1", threadId: 3, minScore: 150 },
          { chatId: "-1", threadId: 3 },
        ])
      )
    ).toEqual([{ chatId: "-1", threadId: 3 }]);
  });

  it("rỗng → tắt Telegram, không throw", () => {
    expect(parseRadarTelegramTargets("")).toEqual([]);
    expect(parseRadarTelegramTargets(undefined)).toEqual([]);
  });

  it("có giá trị nhưng không có chatId hợp lệ → cảnh báo, không im lặng", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Đúng lỗi placeholder '-100...' trên VPS: không có chatId số hợp lệ.
      expect(
        parseRadarTelegramTargets(JSON.stringify([{ chatId: "-100...", label: "public" }]))
      ).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("RADAR_TELEGRAM_TARGETS");
      expect(String(warn.mock.calls[0][0])).toContain("chatId hợp lệ");

      expect(parseRadarTelegramTargets("[not json")).toEqual([]);
      expect(parseRadarTelegramTargets("admin, -100...")).toEqual([]);
      expect(parseRadarTelegramTargets("[]")).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(4);

      parseRadarTelegramTargets("");
      parseRadarTelegramTargets(undefined);
      expect(warn).toHaveBeenCalledTimes(4);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("buildRadarAlertHtml", () => {
  const rich = row({
    symbol: "WIF",
    pair: "WIFUSDT",
    bias: "continuation",
    score: 88,
    entryQuality: 76,
    price: 100,
    changePct: 12.4,
    atrPct: 2,
    impulseAgeHours: 1.2,
    invalidationPrice: 97,
    invalidationNote: "mất EMA20",
    clusterLabel: "Meme",
    clusterSize: 6,
    clusterLeader: true,
    chaseRisk: true,
    liquidityRisk: true,
    setup: {
      direction: "BULLISH",
      entryLow: 98.5,
      entryHigh: 99.5,
      tp1: 103,
      tp2: 107,
      stopLoss: 97,
      riskRewardRatio: 2,
    },
  });

  it("đủ vùng entry + mức vô hiệu tham chiếu, fact có link, giờ UTC+7", () => {
    const html = buildRadarAlertHtml(rich, market, [fact(1), fact(2), fact(3), fact(4)], {
      baseUrl: "https://coins.run.place",
      now: new Date("2026-11-23T07:32:40.000Z"),
    });

    expect(html).toContain("<b>$WIF</b>");
    expect(html).toContain("score <b>88</b>/100");
    expect(html).toContain("tier <b>URGENT</b>");
    expect(html).toContain("Cluster: Meme (6 coin) · leader");
    expect(html).toContain("Không đuổi giá");
    expect(html).toContain("Thanh khoản mỏng");
    expect(html).toContain("• Entry: 98.5–99.5");
    expect(html).toContain("• SL: 97");
    expect(html).toContain("• TP1: 103 · TP2: 107 · R:R 2");
    expect(html).toContain("• Vô hiệu: 97 (-3.00%) · mất EMA20");
    expect(html).toContain("Vì sao lúc này");
    expect(html).toContain("https://www.binance.com/en/support/announcement/ann-1");
    expect(html).not.toContain("ann-4");
    expect(html).toContain("14:32 UTC+7");
  });

  it("hiển thị tier WATCH và vai trò laggard, không bật cờ khi không có", () => {
    const html = buildRadarAlertHtml(
      row({
        symbol: "LAG",
        score: 68,
        entryQuality: 45,
        impulseAgeHours: 10,
        clusterLabel: "AI",
        clusterSize: 2,
        clusterLaggard: true,
      }),
      market,
      [],
      { tier: "WATCH" }
    );

    expect(html).toContain("tier <b>WATCH</b>");
    expect(html).toContain("Cluster: AI (2 coin) · laggard");
    expect(html).not.toContain("Không đuổi giá");
    expect(html).not.toContain("Thanh khoản mỏng");
  });

  it("escape ticker/label và không bịa entry khi thiếu ATR", () => {
    const html = buildRadarAlertHtml(
      row({ symbol: "A<B", label: "<script>", atrPct: null, invalidationPrice: null }),
      market,
      []
    );

    expect(html).toContain("$A&lt;B");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("• Entry:");
    expect(html).not.toContain("• Vô hiệu:");
  });

  it("setup ưu tiên row.setup swing4h; chỉ rơi về ATR khi row chưa có setup", () => {
    expect(radarSetupLevels(rich)?.entryLow).toBe(98.5);
    expect(radarSetupLevels(rich)?.tp1).toBe(103);
    expect(radarSetupLevels(rich)?.riskRewardRatio).toBe(2);
    expect(radarSetupLevels(row({ price: 100, atrPct: 2 }))?.entryLow).toBe(99);
    expect(radarSetupLevels(row({ atrPct: null }))).toBeNull();
    expect(radarSetupLevels(row({ bias: "neutral" }))).toBeNull();
  });

  it("nút: chart luôn có, Mở Radar chỉ khi có base URL", () => {
    expect(buildRadarAlertButtons(rich, null).map((button) => button.text)).toEqual([
      "Chart Binance",
    ]);
    expect(buildRadarAlertButtons(rich, "https://coins.run.place")[1]).toEqual({
      text: "Mở Radar",
      url: "https://coins.run.place/radar?symbol=WIF",
    });
  });
});

describe("buildRadarWebhookPayload — tương thích payload cũ", () => {
  it("không catalyst: đúng 7 field cũ, url vẫn tương đối", () => {
    const payload = buildRadarWebhookPayload(
      row({ symbol: "ALT" }),
      market,
      [],
      new Date("2026-11-23T07:32:40.000Z")
    );

    expect(Object.keys(payload).sort()).toEqual(
      ["at", "bias", "price", "score", "symbol", "text", "url"].sort()
    );
    expect(payload.url).toBe("/radar?symbol=ALT");
    expect(payload.at).toBe("2026-11-23T07:32:40.000Z");
    expect(payload.text).toBe(buildRadarAlertText(row({ symbol: "ALT" }), market, []));
  });

  it("catalyst: giữ catalyst=true và shape facts cũ", () => {
    const payload = buildRadarWebhookPayload(row({ symbol: "ARB" }), market, [fact(1)]);

    expect(payload.catalyst).toBe(true);
    expect(payload.facts).toEqual([
      {
        externalId: "ann-1",
        type: "LISTING",
        source: "BINANCE_ANNOUNCEMENT",
        title: "Binance will list ARB (1)",
        url: "https://www.binance.com/en/support/announcement/ann-1",
      },
    ]);
  });
});

function newClusterEvent(overrides: Partial<ClusterEvent> = {}): ClusterEvent {
  return {
    type: "new",
    at: "2026-11-23T07:00:00.000Z",
    side: "gainer",
    clusterId: "ai-abc123",
    label: "AI",
    size: 3,
    leader: "WIF",
    avgChangePct: 4.25,
    direction: "up",
    members: ["WIF", "TAO", "FET"],
    ...overrides,
  };
}

describe("cluster alert — payload webhook/HTML/deep link", () => {
  it("text giữ đúng nội dung webhook cũ", () => {
    const text = buildClusterAlertText(newClusterEvent(), market);

    expect(text).toContain("[Radar] Cụm mới: AI (gainer)");
    expect(text).toContain("3 coin · TB 24h +4.25% · cụm tăng");
    expect(text).toContain("Leader: $WIF");
    expect(text).toContain("Members: WIF, TAO, FET");
    expect(text).toContain("Không phải khuyến nghị đầu tư.");
  });

  it("webhook payload giữ shape cũ và url tương đối tới cụm", () => {
    const payload = buildClusterWebhookPayload(
      newClusterEvent(),
      market,
      new Date("2026-11-23T07:32:40.000Z")
    );

    expect(Object.keys(payload).sort()).toEqual(
      ["at", "clusterId", "clusterLabel", "event", "side", "text", "url"].sort()
    );
    expect(payload.url).toBe("/radar?side=gainer&cluster=ai-abc123");
    expect(payload.at).toBe("2026-11-23T07:32:40.000Z");
    expect(payload.event).toBe("new");
  });

  it("HTML escape label/member và deep link đúng cụm", () => {
    const html = buildClusterAlertHtml(
      newClusterEvent({ label: "<b>AI</b>", members: ["A&B"] }),
      market,
      { baseUrl: "https://coins.run.place", now: new Date("2026-11-23T07:32:40.000Z") }
    );

    expect(html).toContain("RADAR CLUSTER");
    expect(html).toContain("&lt;b&gt;AI&lt;/b&gt;");
    expect(html).toContain("A&amp;B");
    expect(html).not.toContain("<b>AI</b>");
    expect(html).toContain("14:32 UTC+7");
    expect(buildClusterAlertButtons(newClusterEvent(), "https://coins.run.place")).toEqual([
      {
        text: "Mở cụm Radar",
        url: "https://coins.run.place/radar?side=gainer&cluster=ai-abc123",
      },
    ]);
    expect(buildClusterAlertButtons(newClusterEvent(), null)).toEqual([]);
  });

  it("buildClusterDeliveries: webhook + telegram, HTML/buttons/chatId đúng target", () => {
    const targets: RadarTelegramTarget[] = [
      { chatId: "-100111", threadId: 42, label: "paid" },
      { chatId: "-100222", label: "public" },
    ];
    const deliveries = buildClusterDeliveries({
      events: [newClusterEvent()],
      market,
      day: "2026-11-23",
      webhook: true,
      targets,
      baseUrl: "https://coins.run.place",
      at: new Date("2026-11-23T07:32:40.000Z"),
    });

    expect(deliveries).toHaveLength(3);
    expect(deliveries[0]).toMatchObject({
      alertKey: "gainer|ai-abc123|new|2026-11-23",
      channel: "webhook",
      targetKey: "webhook",
    });
    expect(deliveries[1]).toMatchObject({
      alertKey: "cluster-digest|2026-11-23T07:32|telegram:-100111:42",
      channel: "telegram",
      targetKey: "telegram:-100111:42",
      payload: {
        chatId: "-100111",
        threadId: 42,
        buttons: [
          {
            text: "Mở cụm AI",
            url: "https://coins.run.place/radar?side=gainer&cluster=ai-abc123",
          },
        ],
      },
    });
    expect(String((deliveries[1].payload as { html?: string }).html)).toContain("RADAR CLUSTER");
    expect(deliveries[2].targetKey).toBe("telegram:-100222:");
    expect(deliveries[2].payload).not.toHaveProperty("threadId");
  });

  it("leader-change: HTML/text nêu leader mới và leader trước", () => {
    const event = newClusterEvent({
      type: "leader-change",
      leader: "TAO",
      previousLeader: "WIF",
    });

    expect(buildClusterAlertText(event, market)).toContain("Leader đổi");
    expect(buildClusterAlertText(event, market)).toContain("Leader: $TAO · trước $WIF");
    const html = buildClusterAlertHtml(event, market, {
      baseUrl: "https://coins.run.place",
      now: new Date("2026-11-23T07:32:40.000Z"),
    });
    expect(html).toContain("Leader đổi");
    expect(html).toContain("Leader: $TAO · trước $WIF");
    expect(html).toContain("14:32 UTC+7");
  });

  it("strengthening/weakening: nêu đúng chiều và độ lớn delta", () => {
    const stronger = newClusterEvent({ type: "strengthening", deltaPct: 2.5 });
    const weaker = newClusterEvent({ type: "weakening", deltaPct: -1.8 });

    expect(buildClusterAlertHtml(stronger, market)).toContain("Cụm mạnh lên");
    expect(buildClusterAlertHtml(stronger, market)).toContain(
      "Sức mạnh tăng 2.50 điểm % so với lần trước"
    );
    expect(buildClusterAlertHtml(weaker, market)).toContain("Cụm yếu đi");
    expect(buildClusterAlertHtml(weaker, market)).toContain(
      "Sức mạnh giảm 1.80 điểm % so với lần trước"
    );
    expect(buildClusterAlertText(weaker, market)).toContain(
      "Sức mạnh giảm 1.80 điểm % so với lần trước"
    );
  });

  it("deliveries fan-out đủ 4 loại sự kiện tới mọi chat/topic, dedupe key theo type", () => {
    const events: ClusterEvent[] = [
      newClusterEvent({ type: "new" }),
      newClusterEvent({ type: "leader-change", leader: "TAO", previousLeader: "WIF" }),
      newClusterEvent({ type: "strengthening", deltaPct: 2.5, clusterId: "ai-abc123" }),
      newClusterEvent({ type: "weakening", deltaPct: -1.8, clusterId: "def-456" }),
    ];
    const targets: RadarTelegramTarget[] = [
      { chatId: "-100111", threadId: 42 },
      { chatId: "-100222" },
    ];

    const deliveries = buildClusterDeliveries({
      events,
      market,
      day: "2026-11-23",
      webhook: true,
      targets,
      baseUrl: "https://coins.run.place",
      at: new Date("2026-11-23T07:32:40.000Z"),
    });

    expect(deliveries.filter((delivery) => delivery.channel === "webhook")).toHaveLength(4);
    // R2: Telegram mặc định chỉ nhận ACTIONABLE (new/leader-change);
    // strengthening/weakening là WATCH nên chỉ vào webhook. Các cụm ACTIONABLE
    // trong cùng một lượt được gộp vào 1 tin Telegram cho mỗi target.
    const telegram = deliveries.filter((delivery) => delivery.channel === "telegram");
    expect(telegram).toHaveLength(targets.length);
    expect(telegram.every((delivery) => delivery.alertKey.startsWith("cluster-digest|"))).toBe(
      true
    );

    const keys = new Set(deliveries.map((delivery) => delivery.alertKey));
    expect([...keys].sort()).toEqual(
      [
        "gainer|ai-abc123|new|2026-11-23",
        "gainer|ai-abc123|leader-change|2026-11-23",
        "gainer|ai-abc123|strengthening|2026-11-23",
        "gainer|def-456|weakening|2026-11-23",
        "cluster-digest|2026-11-23T07:32|telegram:-100111:42",
        "cluster-digest|2026-11-23T07:32|telegram:-100222:",
      ].sort()
    );

    for (const delivery of telegram) {
      const payload = delivery.payload as {
        chatId?: string;
        html?: string;
        buttons?: Array<{ url: string }>;
      };
      expect(["-100111", "-100222"]).toContain(payload.chatId);
      expect(payload.html).toContain("RADAR CLUSTER");
      // Cùng side chỉ cụm mạnh nhất vào Telegram; các sự kiện còn lại vào webhook.
      expect(payload.html).toContain("Cụm mới");
      expect(payload.buttons).toHaveLength(1);
      expect(payload.buttons?.[0]?.url).toMatch(
        /^https:\/\/coins\.run\.place\/radar\?side=gainer&cluster=/
      );
    }
  });

  it("bỏ cụm trùng giữa các side: cùng member + cùng loại sự kiện chỉ giữ cụm mạnh nhất", () => {
    const gainer = newClusterEvent({ side: "gainer", avgChangePct: 3.5, clusterId: "c1" });
    const loser = newClusterEvent({ side: "loser", avgChangePct: -5.2, clusterId: "c1" });
    const unusual = newClusterEvent({ side: "unusual", avgChangePct: 4.1, clusterId: "c1" });
    const deduped = dedupeClusterEvents([gainer, loser, unusual]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].side).toBe("loser");

    const picked = selectClusterAlertEvents([gainer, loser, unusual], new Set(), "2026-11-23");
    expect(picked.map((event) => event.side)).toEqual(["loser"]);
  });

  it("mỗi side chỉ đưa cụm mạnh nhất vào tin Telegram; cụm yếu hơn vẫn vào webhook", () => {
    const weaker = newClusterEvent({ clusterId: "weak", label: "WEAK", avgChangePct: 3.2 });
    const stronger = newClusterEvent({ clusterId: "strong", label: "STRONG", avgChangePct: 9.5 });
    expect(selectClusterTelegramEvents([weaker, stronger])).toEqual([stronger]);

    const deliveries = buildClusterDeliveries({
      events: [weaker, stronger],
      market,
      day: "2026-11-23",
      webhook: true,
      targets: [{ chatId: "-100111" }],
      baseUrl: "https://coins.run.place",
      at: new Date("2026-11-23T07:32:40.000Z"),
    });
    expect(deliveries.filter((delivery) => delivery.channel === "webhook")).toHaveLength(2);
    const telegram = deliveries.filter((delivery) => delivery.channel === "telegram");
    expect(telegram).toHaveLength(1);
    const html = String((telegram[0].payload as { html?: string }).html);
    expect(html).toContain("STRONG");
    expect(html).not.toContain("WEAK");
  });

  it("buildClusterDigestHtml gộp nhiều cụm, escape HTML và ghi giờ UTC+7", () => {
    const html = buildClusterDigestHtml(
      [
        newClusterEvent({ label: "AI & <b>", avgChangePct: 4.25 }),
        newClusterEvent({ clusterId: "def-456", label: "DeFi", side: "loser", avgChangePct: -5.5, direction: "down" }),
      ],
      market,
      { now: new Date("2026-11-23T07:32:40.000Z") }
    );
    expect(html).toContain("RADAR CLUSTER");
    expect(html).toContain("2 cụm đáng chú ý");
    expect(html).toContain("AI &amp; &lt;b&gt;");
    expect(html).toContain("DeFi");
    expect(html).toContain("14:32 UTC+7");
  });

  it("cooldown theo leader hoặc member trùng ≥50%", () => {
    const event = newClusterEvent({ leader: "WIF", members: ["WIF", "TAO", "NEW"] });
    const now = Date.parse("2026-11-23T08:00:00.000Z");
    const prior = {
      key: "gainer|old|new|2026-11-23",
      at: new Date("2026-11-23T07:00:00.000Z").toISOString(),
      symbol: "gainer|WIF,TAO,FET",
    };
    expect(isClusterCooling(event, [prior], now - 6 * 3_600_000, now)).toBe(true);

    const leaderOnly = newClusterEvent({ leader: "WIF", members: ["WIF", "AAA", "BBB", "CCC"] });
    const priorLeader = {
      ...prior,
      leader: "WIF",
      members: ["WIF", "TAO", "FET"],
    };
    expect(isClusterCooling(leaderOnly, [priorLeader], now - 6 * 3_600_000, now)).toBe(true);
    expect(isClusterCooling(leaderOnly, [priorLeader], now - 30 * 60_000, now)).toBe(false);
  });

  it("chỉ webhook hoặc chỉ telegram theo kênh bật", () => {
    const webhookOnly = buildClusterDeliveries({
      events: [newClusterEvent()],
      market,
      day: "2026-11-23",
      webhook: true,
      targets: [],
      baseUrl: null,
    });
    expect(webhookOnly.map((delivery) => delivery.channel)).toEqual(["webhook"]);

    const telegramOnly = buildClusterDeliveries({
      events: [newClusterEvent()],
      market,
      day: "2026-11-23",
      webhook: false,
      targets: [{ chatId: "-1" }],
      baseUrl: null,
    });
    expect(telegramOnly.map((delivery) => delivery.channel)).toEqual(["telegram"]);
    expect(telegramOnly[0].payload).toMatchObject({ chatId: "-1", buttons: [] });
  });
});

describe("dispatchRadarAlerts — lane fast chỉ gửi URGENT", () => {
  const fastRuntime = {
    alertMinScore: 65,
    alertMinEntry: 40,
    alertMaxImpulseHours: 12,
    alertCooldownHours: 6,
    alertMinConfirmations: 2,
    alertWebhookUrl: "https://hook.test/radar",
    telegramTargets: [{ chatId: "-100777", label: "env-main" }],
  } as unknown as RadarRuntimeConfig;

  // URGENT: score/entry/impulse cao và được xác nhận bởi cụm ≥ 3 coin.
  const urgentRow = row({
    symbol: "URG",
    pair: "URGUSDT",
    score: 90,
    entryQuality: 80,
    impulseAgeHours: 1,
    clusterSize: 4,
    clusterLabel: "AI cluster",
  });
  // ACTIONABLE đủ 2 xác nhận R3 cho Telegram: spotLed + không chaseRisk.
  const actionableRow = row({
    symbol: "ACT",
    pair: "ACTUSDT",
    score: 78,
    entryQuality: 55,
    impulseAgeHours: 8,
    spotLed: true,
    chaseRisk: false,
  });
  const watchRow = row({
    symbol: "WAT",
    pair: "WATUSDT",
    score: 68,
    entryQuality: 45,
    impulseAgeHours: 10,
  });

  const envKeys = [
    "NODE_ENV",
    "RADAR_DEMO",
    "TELEGRAM_BOT_TOKEN",
    "RADAR_PUBLIC_URL",
    "RADAR_ALERT_DIGEST",
  ] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    // dispatchRadarAlerts tự no-op khi NODE_ENV=test — đây là điều kiện duy nhất
    // phải hạ xuống để chạy phần dựng delivery thật.
    Object.assign(process.env, { NODE_ENV: "production" });
    delete process.env.RADAR_DEMO;
    delete process.env.RADAR_ALERT_DIGEST;
    process.env.TELEGRAM_BOT_TOKEN = "test-token";
    process.env.RADAR_PUBLIC_URL = "https://radar.test";

    jest.mocked(readRadarRuntimeConfig).mockResolvedValue(
      {} as Awaited<ReturnType<typeof readRadarRuntimeConfig>>
    );
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue(fastRuntime);
    jest.mocked(readActiveRadarSubscribers).mockResolvedValue([]);
    jest.mocked(enqueueRadarOutbox).mockReset();
    jest.mocked(enqueueRadarOutbox).mockImplementation(async (deliveries) => deliveries.length);
    jest.mocked(drainRadarAlertOutbox).mockReset();
    jest
      .mocked(drainRadarAlertOutbox)
      .mockResolvedValue({ sent: 2 } as Awaited<ReturnType<typeof drainRadarAlertOutbox>>);
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else Object.assign(process.env, { [key]: savedEnv[key] });
    }
  });

  it("lane=fast chỉ dựng delivery cho URGENT, bỏ ACTIONABLE/WATCH", async () => {
    const sent = await dispatchRadarAlerts([urgentRow, actionableRow, watchRow], market, {
      lane: "fast",
    });

    expect(enqueueRadarOutbox).toHaveBeenCalledTimes(1);
    const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
    expect(deliveries.map((delivery) => delivery.alertKey.split("|")[0])).toEqual(["URG", "URG"]);
    expect(deliveries.every((delivery) => delivery.tier === "URGENT")).toBe(true);
    expect(deliveries.map((delivery) => delivery.channel).sort()).toEqual(["telegram", "webhook"]);
    expect(deliveries.some((delivery) => /^(ACT|WAT)\|/.test(delivery.alertKey))).toBe(false);
    // Outbox được drain ngay trong lượt và số đã gửi là kết quả trả về.
    expect(drainRadarAlertOutbox).toHaveBeenCalledTimes(1);
    expect(sent).toBe(2);
  });

  it("lane mặc định (full): WATCH chỉ webhook; URGENT/ACTIONABLE đủ 2 kênh", async () => {
    await dispatchRadarAlerts([urgentRow, actionableRow, watchRow], market);

    const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
    expect(new Set(deliveries.map((delivery) => delivery.alertKey.split("|")[0]))).toEqual(
      new Set(["URG", "ACT", "WAT"])
    );
    expect(deliveries).toHaveLength(5);

    const watch = deliveries.filter((delivery) => delivery.alertKey.startsWith("WAT|"));
    expect(watch.map((delivery) => delivery.channel)).toEqual(["webhook"]);
    expect(watch.every((delivery) => delivery.tier === "WATCH")).toBe(true);

    const actionable = deliveries.filter((delivery) => delivery.alertKey.startsWith("ACT|"));
    expect(actionable.map((delivery) => delivery.channel).sort()).toEqual(["telegram", "webhook"]);
    expect(actionable.every((delivery) => delivery.tier === "ACTIONABLE")).toBe(true);
  });

  it("R2: tier bị precision khoá thì bỏ Telegram nhưng vẫn gửi webhook", async () => {
    jest.mocked(readAlertPrecision).mockResolvedValueOnce({
      windowDays: 30,
      coverage: [],
      clusterCells: [],
      clusterCoverage: [],
      cells: [
        {
          tier: "ACTIONABLE",
          horizon: "4h",
          n: 25,
          wins: 5,
          hitRate: 20,
          ciLow: 9,
          ciHigh: 39,
          avgEdgePct: -0.5,
          reliable: true,
          belowCoinFlip: true,
        },
      ],
    });

    await dispatchRadarAlerts([urgentRow, actionableRow], market);

    const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
    expect(deliveries.every((d) => d.channel !== "telegram" || d.alertKey.startsWith("URG|"))).toBe(true);
    expect(deliveries.filter((d) => d.channel === "webhook").map((d) => d.alertKey.split("|")[0])).toEqual([
      "URG",
      "ACT",
    ]);
  });

  it("R3: ACTIONABLE thiếu xác nhận → chỉ webhook, đủ xác nhận mới có Telegram; URGENT miễn cổng", async () => {
    const thinActionable = row({
      symbol: "THIN",
      pair: "THINUSDT",
      score: 78,
      entryQuality: 55,
      impulseAgeHours: 8,
      chaseRisk: false,
    });
    expect(countAlertConfirmations(thinActionable)).toBe(1);
    expect(passesTelegramConfirmationGate(thinActionable, "ACTIONABLE", 2)).toBe(false);
    expect(passesTelegramConfirmationGate(thinActionable, "URGENT", 2)).toBe(true);
    expect(passesTelegramConfirmationGate(thinActionable, "ACTIONABLE", 0)).toBe(true);

    await dispatchRadarAlerts([thinActionable, actionableRow], market);

    const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
    const thin = deliveries.filter((d) => d.alertKey.startsWith("THIN|"));
    expect(thin.map((d) => d.channel)).toEqual(["webhook"]);
    const act = deliveries.filter((d) => d.alertKey.startsWith("ACT|"));
    expect(act.map((d) => d.channel).sort()).toEqual(["telegram", "webhook"]);
  });

  it("R3: countAlertConfirmations đếm đủ 7 tín hiệu, bỏ qua giá trị thiếu", () => {
    expect(countAlertConfirmations(row({ impulseAgeHours: null }))).toBe(0);
    expect(countAlertConfirmations(row({}))).toBe(1);
    expect(
      countAlertConfirmations(
        row({
          catalystTriggered: true,
          clusterSize: 3,
          spotLed: true,
          impulseAgeHours: 3,
          chaseRisk: false,
          fundingRate: 0.0002,
          liquidityRisk: false,
        })
      )
    ).toBe(7);
    expect(
      countAlertConfirmations(
        row({
          impulseAgeHours: 3.1,
          fundingRate: 0.0005,
          liquidityRisk: true,
          chaseRisk: true,
        })
      )
    ).toBe(0);
  });

  it("lane=fast với chỉ ACTIONABLE/WATCH → không enqueue, không drain, trả 0", async () => {
    const sent = await dispatchRadarAlerts([actionableRow, watchRow], market, { lane: "fast" });

    expect(sent).toBe(0);
    expect(enqueueRadarOutbox).not.toHaveBeenCalled();
    expect(drainRadarAlertOutbox).not.toHaveBeenCalled();
  });

  it("R5: lane=fast không dựng digest dù bật RADAR_ALERT_DIGEST (chỉ URGENT realtime)", async () => {
    process.env.RADAR_ALERT_DIGEST = "1";
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    try {
      const sent = await dispatchRadarAlerts([actionableRow, watchRow], market, { lane: "fast" });
      expect(sent).toBe(0);
      expect(enqueueRadarOutbox).not.toHaveBeenCalled();
      expect(drainRadarAlertOutbox).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("R4: symbol vừa có tin Telegram trong quiet window → row alert chỉ đi webhook", async () => {
    const writeQuiet = jest.fn(async () => undefined);
    const now = Date.now();

    await dispatchRadarAlerts([actionableRow], market, {
      quiet: {
        readQuiet: async () => [
          { key: "quiet|ACT", at: new Date(now - 10 * 60_000).toISOString(), symbol: "act" },
        ],
        writeQuiet,
      },
    });

    const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
    expect(deliveries.map((d) => d.channel)).toEqual(["webhook"]);
    expect(deliveries.some((d) => d.alertKey.startsWith("ACT|"))).toBe(true);
    expect(writeQuiet).not.toHaveBeenCalled();
  });

  it("R5: digest gộp ACTIONABLE/WATCH vào 1 tin Telegram mỗi target, URGENT vẫn realtime", async () => {
    process.env.RADAR_ALERT_DIGEST = "1";
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      ...fastRuntime,
      telegramTargets: [
        { chatId: "-100777", label: "all", tiers: ["URGENT", "ACTIONABLE", "WATCH"] },
      ],
    } as unknown as RadarRuntimeConfig);
    const watchTelegramRow = row({
      symbol: "WAT",
      pair: "WATUSDT",
      score: 68,
      entryQuality: 45,
      impulseAgeHours: 10,
      spotLed: true,
      chaseRisk: false,
    });
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    try {
      await dispatchRadarAlerts([urgentRow, actionableRow, watchTelegramRow], market);

      const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
      const urgent = deliveries.filter((d) => d.alertKey.startsWith("URG|"));
      expect(urgent.map((d) => d.channel).sort()).toEqual(["telegram", "webhook"]);
      const digest = deliveries.filter((d) => d.alertKey.startsWith("digest|"));
      expect(digest).toHaveLength(1);
      expect(digest[0]).toMatchObject({
        channel: "telegram",
        targetKey: "telegram:-100777:",
        tier: "ACTIONABLE",
        biasLogId: null,
        payload: { chatId: "-100777" },
      });
      const html = String((digest[0].payload as { html?: string }).html);
      expect(html).toContain("RADAR DIGEST");
      expect(html).toContain("$ACT");
      expect(html).toContain("$WAT");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const webhookBody = String((fetchSpy.mock.calls[0][1] as RequestInit).body);
      expect(webhookBody).toContain("2 tín hiệu mới");
      // Không còn delivery Telegram rời cho ACT/WAT.
      expect(
        deliveries.filter(
          (d) => d.channel === "telegram" && /^(ACT|WAT)\|/.test(d.alertKey)
        )
      ).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("R4+R5: digest bỏ symbol đang quiet nhưng vẫn gộp symbol khác; URGENT giữ realtime", async () => {
    process.env.RADAR_ALERT_DIGEST = "1";
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      ...fastRuntime,
      telegramTargets: [
        { chatId: "-100777", label: "all", tiers: ["URGENT", "ACTIONABLE", "WATCH"] },
      ],
    } as unknown as RadarRuntimeConfig);
    const watchTelegramRow = row({
      symbol: "WAT",
      pair: "WATUSDT",
      score: 68,
      entryQuality: 45,
      impulseAgeHours: 10,
      spotLed: true,
      chaseRisk: false,
    });
    const now = Date.now();
    const readQuiet = jest.fn(async () => [
      { key: "quiet|ACT", at: new Date(now - 5 * 60_000).toISOString(), symbol: "ACT" },
    ]);
    const writeQuiet = jest.fn(async () => undefined);
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    try {
      await dispatchRadarAlerts([urgentRow, actionableRow, watchTelegramRow], market, {
        quiet: { readQuiet, writeQuiet },
      });

      const deliveries = jest.mocked(enqueueRadarOutbox).mock.calls[0][0];
      const digest = deliveries.filter((d) => d.alertKey.startsWith("digest|"));
      expect(digest).toHaveLength(1);
      const html = String((digest[0].payload as { html?: string }).html);
      expect(html).toContain("$WAT");
      expect(html).not.toContain("$ACT");
      expect(html).toContain("1 tín hiệu");
      expect(digest[0].tier).toBe("WATCH");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // ACT vẫn đi webhook digest (webhook không bị quiet); WAT vào Telegram digest.
      const webhookBody = String((fetchSpy.mock.calls[0][1] as RequestInit).body);
      expect(webhookBody).toContain("$ACT");
      expect(
        deliveries.some(
          (d) => d.channel === "telegram" && d.alertKey.startsWith("ACT|")
        )
      ).toBe(false);
      expect(
        deliveries.some(
          (d) => d.channel === "telegram" && d.alertKey.startsWith("URG|")
        )
      ).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("R4 quiet window + R5 digest builder", () => {
  it("isSymbolQuiet theo symbol (không phân biệt hoa/thường), window 0 = tắt", () => {
    const now = Date.parse("2026-12-19T10:00:00.000Z");
    const entries: SentAlert[] = [
      { key: "quiet|BTC", at: "2026-12-19T09:30:00.000Z", symbol: "BTC" },
    ];
    expect(quietKeyForSymbol(" btc ")).toBe("BTC");
    expect(isSymbolQuiet(entries, "btc", now, 60)).toBe(true);
    expect(isSymbolQuiet(entries, "BTC", now, 20)).toBe(false);
    expect(isSymbolQuiet(entries, "BTC", now, 0)).toBe(false);
    expect(isSymbolQuiet(entries, "ETH", now, 60)).toBe(false);
    expect(isSymbolQuiet([], "BTC", now, 60)).toBe(false);
    // Mốc ở tương lai (đồng hồ lệch) không tính là quiet.
    expect(
      isSymbolQuiet(
        [{ key: "q", at: "2026-12-19T10:05:00.000Z", symbol: "BTC" }],
        "BTC",
        now,
        60
      )
    ).toBe(false);
  });

  it("pruneQuietEntries bỏ entry hỏng hoặc cũ hơn 7 ngày", () => {
    const now = Date.parse("2026-12-19T10:00:00.000Z");
    expect(
      pruneQuietEntries(
        [
          { key: "ok", at: "2026-12-19T09:00:00.000Z", symbol: "BTC" },
          { key: "old", at: "2026-12-01T09:00:00.000Z", symbol: "ETH" },
          { key: "bad", at: "not-a-date", symbol: "SOL" },
          { key: "nosym", at: "2026-12-19T09:00:00.000Z" } as unknown as SentAlert,
        ],
        now
      ).map((e) => e.key)
    ).toEqual(["ok"]);
  });

  it("buildRadarDigestHtml gộp nhiều tín hiệu, escape ticker và ghi tier", () => {
    const html = buildRadarDigestHtml(
      [
        { row: row({ symbol: "ACT", score: 78 }), tier: "ACTIONABLE" },
        { row: row({ symbol: "A<B", score: 68 }), tier: "WATCH" },
      ],
      market,
      { baseUrl: "https://radar.test", now: new Date("2026-11-23T07:32:40.000Z") }
    );
    expect(html).toContain("RADAR DIGEST");
    expect(html).toContain("2 tín hiệu");
    expect(html).toContain("$ACT");
    expect(html).toContain("$A&lt;B");
    expect(html).toContain("tier <b>ACTIONABLE</b>");
    expect(html).toContain("tier <b>WATCH</b>");
    expect(html).toContain("14:32 UTC+7");
  });

  it("buildRadarDigestHtml ghi rõ hướng lệnh, vùng vào, SL/TP và gợi ý hành động", () => {
    const html = buildRadarDigestHtml(
      [
        {
          row: row({
            symbol: "RIVER",
            bias: "continuation",
            price: 1.21,
            setup: {
              direction: "BULLISH",
              entryLow: 1.152,
              entryHigh: 1.19,
              stopLoss: 1.1,
              tp1: 1.3,
              tp2: 1.4,
              riskRewardRatio: 2,
            },
          }),
          tier: "ACTIONABLE",
        },
      ],
      market
    );
    expect(html).toContain("LONG");
    expect(html).toContain("Vào lệnh: <b>1.152–1.19</b>");
    expect(html).toContain("SL <b>1.1</b>");
    expect(html).toContain("TP1 <b>1.3</b>");
    expect(html).toContain("TP2 <b>1.4</b>");
    expect(html).toContain("R:R <b>2</b>");
    expect(html).toContain("chờ giá hồi về vùng, không đuổi giá");
  });

  it("RADAR_QUIET_SENT_KEY là key riêng, không trùng key dedupe cũ", () => {
    expect(RADAR_QUIET_SENT_KEY).toBe("radar.alerts.quiet");
  });
});

describe("dispatchClusterAlerts — outbox trước, dedupe sau", () => {
  const today = new Date().toISOString().slice(0, 10);
  const clusterRuntime = {
    alertWebhookUrl: "https://hook.test/radar",
    telegramTargets: [{ chatId: "-100888", label: "cluster-main" }],
  } as unknown as RadarRuntimeConfig;

  const envKeys = ["NODE_ENV", "RADAR_DEMO", "TELEGRAM_BOT_TOKEN", "RADAR_PUBLIC_URL"] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    // dispatchClusterAlerts tự no-op khi NODE_ENV=test.
    Object.assign(process.env, {
      NODE_ENV: "production",
      TELEGRAM_BOT_TOKEN: "test-token",
      RADAR_PUBLIC_URL: "https://radar.test",
    });
    delete process.env.RADAR_DEMO;

    jest.mocked(readRadarRuntimeConfig).mockResolvedValue(
      {} as Awaited<ReturnType<typeof readRadarRuntimeConfig>>
    );
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue(clusterRuntime);
    jest.mocked(readActiveRadarSubscribers).mockResolvedValue([]);
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else Object.assign(process.env, { [key]: savedEnv[key] });
    }
    jest.restoreAllMocks();
  });

  function makeDeps(
    options: { sent?: SentAlert[]; enqueueError?: Error; enqueueInserted?: number } = {}
  ) {
    const order: string[] = [];
    const sentRows = options.sent ?? [];

    const readSent = jest.fn(async (key?: string) => {
      order.push(`readSent:${key}`);
      return sentRows;
    });
    const enqueue = jest.fn(async (deliveries: RadarOutboxDelivery[]) => {
      order.push("enqueue");
      if (options.enqueueError) throw options.enqueueError;
      return options.enqueueInserted ?? deliveries.length;
    });
    const writeSent = jest.fn(async (rows: SentAlert[], key?: string) => {
      order.push(`writeSent:${key}:${rows.length}`);
    });
    const drain = jest.fn(async () => {
      order.push("drain");
      return { sent: 2 } as Awaited<ReturnType<typeof drainRadarAlertOutbox>>;
    });
    const recordClusters = jest.fn(async (rows: unknown[]) => rows.length);
    const claimAutoTune = jest.fn(async () => false);
    const readAutoTuneState = jest.fn(async (): Promise<ClusterAutoTuneState | null> => null);
    const recordAutoTuneBlocked = jest.fn(async () => {});

    const deps = {
      readSent,
      enqueue,
      writeSent,
      drain,
      recordClusters,
      claimAutoTune,
      readAutoTuneState,
      recordAutoTuneBlocked,
    } as unknown as ClusterAlertDeps;
    return {
      deps,
      order,
      readSent,
      enqueue,
      writeSent,
      drain,
      recordClusters,
      claimAutoTune,
      readAutoTuneState,
      recordAutoTuneBlocked,
    };
  }

  it("enqueue trước, chỉ ghi dedupe cluster sau khi enqueue thành công, rồi mới drain", async () => {
    const event = newClusterEvent();
    const mocks = makeDeps();

    const sent = await dispatchClusterAlerts([event], market, mocks.deps);

    expect(mocks.order).toEqual([
      "readSent:radar.alerts.clusters.sent",
      "enqueue",
      "writeSent:radar.alerts.clusters.sent:1",
      "drain",
    ]);

    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries.map((delivery) => delivery.channel).sort()).toEqual([
      "telegram",
      "webhook",
    ]);
    const webhook = deliveries.filter((delivery) => delivery.channel === "webhook");
    const telegram = deliveries.filter((delivery) => delivery.channel === "telegram");
    expect(webhook.map((delivery) => delivery.alertKey)).toEqual([
      clusterAlertKey(event, today),
    ]);
    expect(telegram).toHaveLength(1);
    expect(telegram[0].alertKey.startsWith("cluster-digest|")).toBe(true);
    expect(telegram[0].payload.clusterEventKeys).toEqual([
      clusterAlertEventKey(event),
    ]);

    const logged = mocks.recordClusters.mock.calls[0][0] as Array<{ channels: string[] }>;
    expect(logged).toHaveLength(1);
    expect(logged[0].channels.sort()).toEqual(["telegram", "webhook"]);

    const written = mocks.writeSent.mock.calls[0][0] as SentAlert[];
    expect(written.map((row) => row.key)).toEqual([clusterAlertKey(event, today)]);
    expect(sent).toBe(2);
  });

  it("enqueue lỗi → không ghi dedupe cluster, không drain, trả 0", async () => {
    const mocks = makeDeps({ enqueueError: new Error("outbox down") });

    const sent = await dispatchClusterAlerts([newClusterEvent()], market, mocks.deps);

    expect(sent).toBe(0);
    expect(mocks.writeSent).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
    expect(mocks.order).toEqual(["readSent:radar.alerts.clusters.sent", "enqueue"]);
  });

  it("enqueue trả 0 (outbox dedupe) → không ghi dedupe cluster", async () => {
    const mocks = makeDeps({ enqueueInserted: 0 });

    const sent = await dispatchClusterAlerts([newClusterEvent()], market, mocks.deps);

    expect(sent).toBe(0);
    expect(mocks.writeSent).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  });

  it("event đã có trong cluster dedupe → không enqueue lại", async () => {
    const event = newClusterEvent();
    const already: SentAlert = {
      key: clusterAlertKey(event, today),
      at: new Date().toISOString(),
      symbol: event.clusterId,
    };
    const mocks = makeDeps({ sent: [already] });

    const sent = await dispatchClusterAlerts([event], market, mocks.deps);

    expect(sent).toBe(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.writeSent).not.toHaveBeenCalled();
    expect(mocks.order).toEqual(["readSent:radar.alerts.clusters.sent"]);
  });

  it("trộn event đã gửi và event mới → chỉ enqueue event mới, dedupe giữ cả hai", async () => {
    const oldEvent = newClusterEvent({ clusterId: "old-1" });
    const newEvent = newClusterEvent({
      clusterId: "new-1",
      type: "strengthening",
      deltaPct: 2.5,
    });
    const already: SentAlert = {
      key: clusterAlertKey(oldEvent, today),
      at: new Date().toISOString(),
      symbol: oldEvent.clusterId,
    };
    const mocks = makeDeps({ sent: [already] });

    await dispatchClusterAlerts([oldEvent, newEvent], market, mocks.deps);

    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(
      new Set(
        deliveries
          .filter((delivery) => delivery.channel === "webhook")
          .map((delivery) => delivery.alertKey)
      )
    ).toEqual(new Set([clusterAlertKey(newEvent, today)]));
    expect(deliveries.some((delivery) => delivery.alertKey === already.key)).toBe(false);

    const written = mocks.writeSent.mock.calls[0][0] as SentAlert[];
    expect(written.map((row) => row.key)).toEqual([
      already.key,
      clusterAlertKey(newEvent, today),
    ]);
  });

  it("cùng nhóm member trong cooldown → không gửi lại dù clusterId khác", async () => {
    const prior: SentAlert = {
      key: "gainer|old-id|new|" + today,
      at: new Date().toISOString(),
      symbol: "gainer|FET,TAO,WIF",
    };
    const mocks = makeDeps({ sent: [prior] });
    const sent = await dispatchClusterAlerts(
      [newClusterEvent({ clusterId: "new-id" })],
      market,
      mocks.deps
    );
    expect(sent).toBe(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("cụm new lặp lại ở ngày khác trong 7 ngày (như 12toaw) → không gửi lại", async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const prior: SentAlert = {
      key: `gainer|cluster-mixed-12toaw0|new|${old.slice(0, 10)}`,
      at: old,
      symbol: "cluster-mixed-12toaw0",
    };
    const event = newClusterEvent({
      clusterId: "cluster-mixed-12toaw0",
      leader: "DOGE",
      members: ["DOGE", "TAO"],
      size: 3,
      avgChangePct: 4.2,
    });
    const mocks = makeDeps({ sent: [prior] });

    const sent = await dispatchClusterAlerts([event], market, mocks.deps);

    expect(sent).toBe(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.writeSent).not.toHaveBeenCalled();
  });

  it("cụm new khác member và khác clusterId vẫn gửi dù có cụm cũ trong 7 ngày", async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const prior: SentAlert = {
      key: `gainer|cluster-mixed-12toaw0|new|${old.slice(0, 10)}`,
      at: old,
      symbol: "cluster-mixed-12toaw0",
    };
    const event = newClusterEvent({
      clusterId: "cluster-ai-newid",
      leader: "AAA",
      members: ["AAA", "BBB", "CCC"],
    });
    const mocks = makeDeps({ sent: [prior] });

    await dispatchClusterAlerts([event], market, mocks.deps);

    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
  });

  it("auto-tune chỉ ghi config khi DB giành được suất", async () => {
    const now = Date.parse("2026-12-23T10:00:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(now);
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      ...clusterRuntime,
      alertClusterAutoTune: true,
      alertClusterMinMovePct: 3,
    } as unknown as RadarRuntimeConfig);
    const updateMock = jest.mocked(updateRadarRuntimeConfig);
    updateMock.mockClear();

    const events = Array.from({ length: 9 }, (_, index) =>
      newClusterEvent({
        clusterId: `cluster-${index}`,
        leader: `LEAD${index}`,
        members: [`A${index}`, `B${index}`, `C${index}`],
      })
    );

    const denied = makeDeps();
    await dispatchClusterAlerts(events, market, denied.deps);
    expect(denied.claimAutoTune).toHaveBeenCalledWith(now, 3.5);
    expect(updateMock).not.toHaveBeenCalled();

    expect(denied.recordAutoTuneBlocked).toHaveBeenCalledWith({
      at: now,
      blockedBy: "claim-rejected",
      current: 3,
      next: 3.5,
      candidateCount: 9,
    });

    const allowed = makeDeps();
    allowed.claimAutoTune.mockResolvedValue(true);
    await dispatchClusterAlerts(events, market, allowed.deps);
    expect(allowed.claimAutoTune).toHaveBeenCalledWith(now, 3.5);
    expect(updateMock).toHaveBeenCalledWith({ alertClusterMinMovePct: 3.5 }, "auto-tune");
    expect(allowed.recordAutoTuneBlocked).not.toHaveBeenCalled();
  });

  it("auto-tune đang trong 2 giờ hoặc hết lượt ngày → ghi lý do bị chặn, không claim", async () => {
    const now = Date.parse("2026-12-23T10:00:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(now);
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      ...clusterRuntime,
      alertClusterAutoTune: true,
      alertClusterMinMovePct: 3,
    } as unknown as RadarRuntimeConfig);
    const updateMock = jest.mocked(updateRadarRuntimeConfig);
    updateMock.mockClear();

    const events = Array.from({ length: 9 }, (_, index) =>
      newClusterEvent({
        clusterId: `cluster-blocked-${index}`,
        leader: `LEADB${index}`,
        members: [`X${index}`, `Y${index}`, `Z${index}`],
      })
    );

    const interval = makeDeps();
    interval.readAutoTuneState.mockResolvedValue({
      lastWriteAt: now - 60_000,
      day: "2026-12-23",
      dayCount: 1,
    });
    await dispatchClusterAlerts(events, market, interval.deps);
    expect(interval.claimAutoTune).not.toHaveBeenCalled();
    expect(interval.recordAutoTuneBlocked).toHaveBeenCalledWith({
      at: now,
      blockedBy: "interval",
      current: 3,
      next: 3.5,
      candidateCount: 9,
    });

    const capped = makeDeps();
    capped.readAutoTuneState.mockResolvedValue({
      lastWriteAt: now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS,
      day: "2026-12-23",
      dayCount: CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY,
    });
    await dispatchClusterAlerts(
      events.map((event) => ({ ...event, clusterId: `${event.clusterId}-cap` })),
      market,
      capped.deps
    );
    expect(capped.claimAutoTune).not.toHaveBeenCalled();
    expect(capped.recordAutoTuneBlocked).toHaveBeenCalledWith({
      at: now,
      blockedBy: "daily-cap",
      current: 3,
      next: 3.5,
      candidateCount: 9,
    });
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe("planClusterAutoTune — giới hạn tần suất ghi", () => {
  const now = Date.parse("2026-12-23T10:00:00.000Z");

  it("chỉ tăng/giảm khi có áp lực candidate, kẹp trong 1–10", () => {
    expect(planClusterAutoTune({ current: 3, candidateCount: 9, now }).next).toBe(3.5);
    expect(planClusterAutoTune({ current: 3, candidateCount: 1, now }).next).toBe(2.5);
    expect(planClusterAutoTune({ current: 10, candidateCount: 20, now }).next).toBe(10);
    expect(planClusterAutoTune({ current: 1, candidateCount: 0, now }).next).toBe(1);
    expect(planClusterAutoTune({ current: 3, candidateCount: 4, now })).toMatchObject({
      shouldWrite: false,
      blockedBy: "no-change",
    });
  });

  it("chặn ghi trong khoảng 2 giờ kể từ lần ghi trước", () => {
    const plan = planClusterAutoTune({
      current: 3,
      candidateCount: 9,
      now,
      state: { lastWriteAt: now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS + 1, day: "2026-12-23", dayCount: 1 },
    });
    expect(plan).toMatchObject({ shouldWrite: false, blockedBy: "interval" });

    const due = planClusterAutoTune({
      current: 3,
      candidateCount: 9,
      now,
      state: { lastWriteAt: now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS, day: "2026-12-22", dayCount: 2 },
    });
    expect(due.shouldWrite).toBe(true);
  });

  it("chặn khi đã đủ số lần ghi/ngày, sang ngày mới thì mở lại", () => {
    const capped = planClusterAutoTune({
      current: 3,
      candidateCount: 9,
      now,
      state: { lastWriteAt: now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS, day: "2026-12-23", dayCount: CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY },
    });
    expect(capped).toMatchObject({ shouldWrite: false, blockedBy: "daily-cap" });

    const nextDay = planClusterAutoTune({
      current: 3,
      candidateCount: 9,
      now,
      state: { lastWriteAt: now - CLUSTER_AUTO_TUNE_MIN_INTERVAL_MS, day: "2026-12-22", dayCount: CLUSTER_AUTO_TUNE_MAX_WRITES_PER_DAY },
    });
    expect(nextDay.shouldWrite).toBe(true);
  });
});

describe("cảnh báo trạng thái (vô hiệu / vùng entry)", () => {
  function state(overrides: Partial<StateAlertInput>): StateAlertInput {
    return {
      symbol: "BREV",
      side: "gainer",
      bias: "continuation",
      price: 100,
      invalidationPrice: 95,
      invalidationNote: "đóng 1h dưới EMA20",
      setup: {
        direction: "BULLISH",
        entryLow: 99,
        entryHigh: 101,
        tp1: 104,
        tp2: 108,
        stopLoss: 97,
        riskRewardRatio: 2,
      },
      prevAt: "2026-11-20T00:00:00.000Z",
      ...overrides,
    };
  }

  it("nhãn tăng chỉ vô hiệu khi giá đóng xuống dưới mốc", () => {
    expect(isInvalidated(state({ price: 96 }))).toBe(false);
    expect(isInvalidated(state({ price: 95 }))).toBe(true);
  });

  it("nhãn giảm vô hiệu khi giá vượt lên trên mốc", () => {
    const input = state({ bias: "exhaustion", invalidationPrice: 105, price: 104 });
    expect(isInvalidated(input)).toBe(false);
    expect(isInvalidated({ ...input, price: 106 })).toBe(true);
  });

  it("vùng entry: vào vùng, bỏ lỡ, còn chờ", () => {
    expect(entryZoneState(state({ price: 100 }))).toBe("in-zone");
    expect(entryZoneState(state({ price: 102.5 }))).toBe("missed");
    expect(entryZoneState(state({ price: 97 }))).toBeNull();
  });

  it("dedupe theo kind + symbol + side + lần ghi; thiếu mốc vô hiệu vẫn báo entry", () => {
    const invalid = state({ price: 94 });
    const sent = new Set([stateAlertKey(invalid, "invalidation")]);
    expect(selectStateAlerts([invalid], new Set())).toHaveLength(1);
    expect(selectStateAlerts([invalid], sent)).toHaveLength(0);
    const noLevel = state({ invalidationPrice: null, price: 100 });
    expect(selectStateAlerts([noLevel], new Set()).map((item) => item.kind)).toEqual([
      "entry-zone",
    ]);
  });
});

describe("alert trạng thái qua outbox + Telegram Radar", () => {
  function state(overrides: Partial<StateAlertInput> = {}): StateAlertInput {
    return {
      symbol: "BREV",
      side: "gainer",
      bias: "continuation",
      price: 100,
      invalidationPrice: 95,
      invalidationNote: "đóng 1h dưới EMA20",
      setup: {
        direction: "BULLISH",
        entryLow: 99,
        entryHigh: 101,
        tp1: 104,
        tp2: 108,
        stopLoss: 97,
        riskRewardRatio: 2,
      },
      score: 80,
      prevAt: "2026-11-20T00:00:00.000Z",
      ...overrides,
    };
  }

  const stateRuntime = {
    alertWebhookUrl: null,
    telegramTargets: [{ chatId: "-100999", label: "state-main" }],
  } as unknown as RadarRuntimeConfig;

  const envKeys = ["NODE_ENV", "RADAR_DEMO", "TELEGRAM_BOT_TOKEN", "RADAR_PUBLIC_URL"] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, {
      NODE_ENV: "production",
      TELEGRAM_BOT_TOKEN: "test-token",
      RADAR_PUBLIC_URL: "https://radar.test",
    });
    delete process.env.RADAR_DEMO;
    delete process.env.RADAR_ALERT_QUIET_UTC;
    jest.mocked(readRadarRuntimeConfig).mockResolvedValue(
      {} as Awaited<ReturnType<typeof readRadarRuntimeConfig>>
    );
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue(stateRuntime);
    jest.mocked(readActiveRadarSubscribers).mockResolvedValue([]);
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else Object.assign(process.env, { [key]: savedEnv[key] });
    }
    jest.restoreAllMocks();
  });

  function makeDeps() {
    const order: string[] = [];
    const readSent = jest.fn(async (key?: string) => {
      order.push(`readSent:${key}`);
      return [] as SentAlert[];
    });
    const enqueue = jest.fn(async (deliveries: RadarOutboxDelivery[]) => {
      order.push("enqueue");
      return deliveries.length;
    });
    const writeSent = jest.fn(async (rows: SentAlert[], key?: string) => {
      order.push(`writeSent:${key}:${rows.length}`);
    });
    const drain = jest.fn(async () => {
      order.push("drain");
      return { sent: 2 } as Awaited<ReturnType<typeof drainRadarAlertOutbox>>;
    });
    const deps = { readSent, writeSent, enqueue, drain } as unknown as StateAlertDeps;
    return { deps, order, readSent, writeSent, enqueue, drain };
  }

  it("HTML trạng thái có plan swing4h, nút chart + Mở Radar", () => {
    const html = buildStateAlertHtml(state({ price: 100 }), "entry-zone", market, {
      baseUrl: "https://radar.test",
      now: new Date("2026-11-23T07:32:40.000Z"),
    });

    expect(html).toContain("RADAR STATE");
    expect(html).toContain("Giá vào vùng entry");
    expect(html).toContain("$BREV");
    expect(html).toContain("Entry: 99–101");
    expect(html).toContain("SL: 97");
    expect(html).toContain("TP1: 104 · TP2: 108 · R:R 2");
    expect(html).toContain("14:32 UTC+7");
    expect(buildStateAlertButtons(state(), "https://radar.test")).toEqual([
      { text: "Chart Binance", url: "https://www.binance.com/en/futures/BREVUSDT" },
      { text: "Mở Radar", url: "https://radar.test/radar?symbol=BREV" },
    ]);
  });

  it("webhook tắt vẫn enqueue Telegram, ghi dedupe sau enqueue, rồi drain", async () => {
    const input = state({ price: 100 });
    const mocks = makeDeps();

    const sent = await dispatchStateAlerts([input], market, mocks.deps);

    expect(sent).toBe(2);
    expect(mocks.order).toEqual([
      "readSent:radar.alerts.invalidations.sent",
      "enqueue",
      "writeSent:radar.alerts.invalidations.sent:1",
      "drain",
    ]);
    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      alertKey: stateAlertKey(input, "entry-zone"),
      channel: "telegram",
      targetKey: "telegram:-100999:",
      payload: { chatId: "-100999" },
    });
    const payload = deliveries[0].payload as {
      html?: string;
      buttons?: Array<{ text: string; url: string }>;
    };
    expect(payload.html).toContain("RADAR STATE");
    expect(payload.html).toContain("SL: 97");
    expect(payload.buttons?.map((button) => button.text)).toEqual(["Chart Binance", "Mở Radar"]);
    expect(mocks.writeSent.mock.calls[0][0].map((row) => row.key)).toEqual([
      stateAlertKey(input, "entry-zone"),
    ]);
  });

  it("có webhook thì fan-out webhook (payload cũ) + Telegram cho cùng alert", async () => {
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      ...stateRuntime,
      alertWebhookUrl: "https://hook.test/state",
    } as RadarRuntimeConfig);
    const input = state({ price: 94 });
    const mocks = makeDeps();

    await dispatchStateAlerts([input], market, mocks.deps);

    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((delivery) => delivery.channel).sort()).toEqual([
      "telegram",
      "webhook",
    ]);
    const webhook = deliveries.find((delivery) => delivery.channel === "webhook")!;
    expect(webhook.alertKey).toBe(stateAlertKey(input, "invalidation"));
    expect(Object.keys(webhook.payload).sort()).toEqual(
      ["at", "bias", "event", "price", "symbol", "text", "url"].sort()
    );
    expect(webhook.payload.text).toContain("Kế hoạch:");
  });

  it("target có minScore cao hơn score tín hiệu cũ thì không gửi Telegram", async () => {
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      alertWebhookUrl: null,
      telegramTargets: [{ chatId: "-100999", minScore: 90 }],
    } as unknown as RadarRuntimeConfig);
    const mocks = makeDeps();

    const sent = await dispatchStateAlerts([state({ score: 70 })], market, mocks.deps);

    expect(sent).toBe(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.writeSent).not.toHaveBeenCalled();
  });

  it("R2: entry-zone ACTIONABLE không tới target chỉ nhận URGENT; invalidation vẫn tới mọi target", async () => {
    jest.mocked(peekRadarRuntimeConfig).mockReturnValue({
      alertWebhookUrl: null,
      telegramTargets: [
        { chatId: "-100999", minScore: 99, tiers: ["URGENT"] },
        { chatId: "-100998", tiers: ["WATCH"] },
      ],
    } as unknown as RadarRuntimeConfig);
    const mocks = makeDeps();

    const sent = await dispatchStateAlerts(
      [state({ price: 100, score: 80 }), state({ symbol: "INV", price: 94, score: 10 })],
      market,
      mocks.deps
    );

    expect(sent).toBe(2);
    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((d) => d.alertKey.includes("|invalidation|"))).toBe(true);
    expect(deliveries.map((d) => (d.payload as { chatId?: string }).chatId).sort()).toEqual([
      "-100998",
      "-100999",
    ]);
    expect(deliveries.every((d) => d.tier === "URGENT")).toBe(true);
  });

  it("R4: symbol đang quiet → entry-zone bị bỏ (ghi dedupe, không enqueue), invalidation vẫn enqueue", async () => {
    const mocks = makeDeps();
    const readQuiet = jest.fn(async () => [
      { key: "quiet|BREV", at: new Date(Date.now() - 60_000).toISOString(), symbol: "BREV" },
    ]);
    const writeQuiet = jest.fn(async (_sent: SentAlert[], _key?: string) => undefined);
    const deps = { ...mocks.deps, readQuiet, writeQuiet } as unknown as StateAlertDeps;

    const entry = await dispatchStateAlerts([state({ price: 100, score: 80 })], market, deps);

    expect(entry).toBe(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
    expect(readQuiet).toHaveBeenCalledWith(RADAR_QUIET_SENT_KEY);
    expect(mocks.writeSent.mock.calls[0][0].map((row) => row.key)).toEqual([
      stateAlertKey(state({ price: 100 }), "entry-zone"),
    ]);
    expect(writeQuiet).not.toHaveBeenCalled();

    const inv = await dispatchStateAlerts([state({ price: 94, score: 10 })], market, deps);

    expect(inv).toBe(2);
    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].alertKey).toBe(stateAlertKey(state({ price: 94 }), "invalidation"));
    expect(writeQuiet).toHaveBeenCalledTimes(1);
    expect(writeQuiet.mock.calls[0]?.[0].map((row) => row.symbol)).toContain("BREV");
    expect(writeQuiet.mock.calls[0]?.[1]).toBe(RADAR_QUIET_SENT_KEY);
  });

  it("R4: sau khi gửi entry-zone Telegram, quiet state được ghi cho symbol", async () => {
    const mocks = makeDeps();
    const writeQuiet = jest.fn(async (_sent: SentAlert[], _key?: string) => undefined);
    const deps = { ...mocks.deps, writeQuiet } as unknown as StateAlertDeps;

    await dispatchStateAlerts([state({ symbol: "ALT", price: 100, score: 80 })], market, deps);

    expect(writeQuiet).toHaveBeenCalledTimes(1);
    expect(writeQuiet.mock.calls[0]?.[0].map((row) => row.symbol)).toEqual(["ALT"]);
  });

  it("R5: bật digest gộp entry-zone/missed-entry vào 1 tin Telegram, invalidation vẫn gửi riêng", async () => {
    process.env.RADAR_ALERT_DIGEST = "1";
    try {
      const mocks = makeDeps();
      const entry = state({ symbol: "AAA", price: 100, score: 80 });
      const missed = state({ symbol: "BBB", price: 103, score: 80 });
      const inv = state({ symbol: "CCC", price: 94, score: 10 });

      const sent = await dispatchStateAlerts([entry, missed, inv], market, mocks.deps);

      expect(sent).toBe(2);
      const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
      const digest = deliveries.filter((delivery) =>
        delivery.alertKey.startsWith("state-digest|")
      );
      expect(digest).toHaveLength(1);
      expect(digest[0]).toMatchObject({
        channel: "telegram",
        targetKey: "telegram:-100999:",
        tier: "ACTIONABLE",
        biasLogId: null,
        payload: { chatId: "-100999" },
      });
      const html = String((digest[0].payload as { html?: string }).html);
      expect(html).toContain("RADAR STATE");
      expect(html).toContain("$AAA");
      expect(html).toContain("$BBB");
      expect(html).not.toContain("$CCC");
      expect(html).toContain("Giá vào vùng entry");
      expect(html).toContain("Bỏ lỡ vùng entry");
      expect(html).toContain("LONG");
      expect(html).toContain("Vào lệnh: <b>99–101</b>");
      expect(html).toContain("SL <b>97</b>");
      expect(html).toContain("TP1 <b>104</b> · TP2 <b>108</b> · R:R <b>2</b>");
      expect(html).toContain("có thể vào lệnh theo kế hoạch");
      expect(html).toContain("không đuổi giá");

      const invalidation = deliveries.filter((delivery) =>
        delivery.alertKey.includes("|invalidation|")
      );
      expect(invalidation).toHaveLength(1);
      expect(invalidation[0].alertKey).toBe(stateAlertKey(inv, "invalidation"));
      expect(mocks.writeSent.mock.calls[0][0].map((row) => row.key)).toEqual([
        stateAlertKey(entry, "entry-zone"),
        stateAlertKey(missed, "missed-entry"),
        stateAlertKey(inv, "invalidation"),
      ]);
    } finally {
      delete process.env.RADAR_ALERT_DIGEST;
    }
  });

  it("R2: tier bị precision khoá thì entry-zone không gửi, invalidation vẫn gửi", async () => {
    jest.mocked(readAlertPrecision).mockResolvedValueOnce({
      windowDays: 30,
      coverage: [],
      clusterCells: [],
      clusterCoverage: [],
      cells: [
        {
          tier: "ACTIONABLE",
          horizon: "4h",
          n: 30,
          wins: 3,
          hitRate: 10,
          ciLow: 3,
          ciHigh: 26,
          avgEdgePct: -1,
          reliable: true,
          belowCoinFlip: true,
        },
        {
          tier: "URGENT",
          horizon: "4h",
          n: 30,
          wins: 3,
          hitRate: 10,
          ciLow: 3,
          ciHigh: 26,
          avgEdgePct: -1,
          reliable: true,
          belowCoinFlip: true,
        },
      ],
    });
    const mocks = makeDeps();

    const sent = await dispatchStateAlerts(
      [state({ price: 100, score: 80 }), state({ symbol: "INV", price: 94, score: 80 })],
      market,
      mocks.deps
    );

    expect(sent).toBe(2);
    const deliveries = mocks.enqueue.mock.calls[0][0] as RadarOutboxDelivery[];
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].alertKey).toContain("|invalidation|");
    expect((deliveries[0].payload as { chatId?: string }).chatId).toBe("-100999");
  });
});
