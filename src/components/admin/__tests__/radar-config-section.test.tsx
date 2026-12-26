import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";

import { RadarConfigSection, buildRadarConfigPayload, type RadarConfigField } from "../RadarConfigSection";

const mockFields: RadarConfigField[] = [
  {
    key: "clusterMaxSize",
    env: "RADAR_CLUSTER_MAX_SIZE",
    label: "Cụm tối đa",
    hint: "3–20",
    group: "cluster",
    type: "int",
    min: 3,
    max: 20,
  },
  {
    key: "alertWebhookUrl",
    env: "RADAR_ALERT_WEBHOOK_URL",
    label: "Webhook alert radar",
    hint: "URL http(s)",
    group: "alert",
    type: "url",
  },
];

const mockPayload = {
  config: { clusterMaxSize: 8, alertWebhookUrl: null },
  applied: ["clusterMaxSize"],
  stored: { clusterMaxSize: 12 },
  updatedAt: "2026-11-19T00:00:00.000Z",
  updatedBy: "admin",
  env: { clusterMaxSize: 8, alertWebhookUrl: null },
  fields: mockFields,
  groups: [
    { id: "cluster", label: "Cụm rotation", hint: "" },
    { id: "alert", label: "Alert radar", hint: "" },
  ],
};

// RADAR-METRIC — card số liệu tải nằm cùng section nên mock phải trả đúng payload theo queryKey.
const mockMetrics = {
  cacheHits: 4,
  cacheMisses: 1,
  cacheHitRate: 80,
  builds: [
    {
      side: "gainer",
      builds: 2,
      failed: 0,
      avgDurationMs: 1200,
      maxDurationMs: 1600,
      avgBinanceRequests: 12,
    },
  ],
};

const mockBiasReview = {
  days: 30,
  since: "2026-10-20T00:00:00.000Z",
  transitionHours: 4,
  logs: 120,
  flips: 18,
  // API luôn trả `engines` (xem BiasReviewPayload); mock thiếu field này làm card
  // đọc `.length` của undefined.
  engines: [{ version: "v3", logs: 120, flips: 18 }],
  rows: [
    {
      bias: "exhaustion",
      label: "Kiệt sức (fade)",
      n: 9,
      horizons: [{ horizon: "4h", n: 9, wins: 4, hitRate: 44.4, avgEdgePct: -1.2, avgRelativePct: -0.8 }],
    },
  ],
  transitions: {
    rows: [
      {
        from: "exhaustion",
        label: "Kiệt sức (fade)",
        total: 9,
        flips: 6,
        flipRate: 66.7,
        byTo: [{ to: "continuation", label: "Tiếp diễn tăng", n: 5 }],
      },
    ],
    columns: [{ bias: "continuation", label: "Tiếp diễn tăng" }],
    afterExhaustion: { total: 9, toContinuation: 5, toContinuationRate: 55.6 },
  },
  generatedAt: "2026-11-19T00:00:00.000Z",
};

const mockAccuracyConsistency = {
  version: "accuracy-consistency-v1",
  generatedAt: "2026-11-19T00:00:00.000Z",
  basis: "full",
  capped: false,
  truncated: false,
  warning: null,
  window: {
    days: 30,
    since: "2026-10-20T00:00:00.000Z",
    until: "2026-11-19T00:00:00.000Z",
    rowsTotal: 120,
    rowsScanned: 120,
    capped: false,
    boundaryRows: 2,
    basis: "full",
  },
  definitions: {
    directionalRule: "",
    populationRule: "",
    lateThresholdsHours: [1, 6, 24],
    candleAlignmentNote: "",
    latencyRule: "",
    overdueRule: "",
    episodeRule: "",
    boundaryRule: "",
    referenceRule: "",
  },
  directional: {
    byHorizonBias: [
      {
        horizon: "1h",
        key: "continuation",
        nWithClose: 100,
        nDirectional: 90,
        wins: 50,
        winRatePct: 55.56,
        avgReturnPct: 1.2,
        avgRelativePct: 0.4,
        avgMfePct: 2.1,
        avgMaePct: -1.1,
      },
    ],
    byHorizonSide: [],
    byHorizonRegime: [],
    byHorizonEngine: [],
  },
  latency: {
    recordedUnverified: [
      {
        horizon: "1h",
        n: 90,
        minSeconds: 3600,
        medianSeconds: 3700,
        p95Seconds: 4000,
        maxSeconds: 4200,
        negativeCount: 0,
        excessMinSeconds: 0,
        excessMedianSeconds: 100,
        excessP95Seconds: 400,
        excessMaxSeconds: 600,
        lateCounts: [
          { thresholdHours: 1, excessSeconds: 3600, count: 0 },
          { thresholdHours: 6, excessSeconds: 21600, count: 0 },
          { thresholdHours: 24, excessSeconds: 86400, count: 0 },
        ],
      },
    ],
    incomplete: [{ horizon: "1h", n: 2, medianSeconds: 3600, p95Seconds: 3700, maxSeconds: 3800 }],
    overduePending: [
      { horizon: "1h", hours: 1, n: 1, medianOverdueSeconds: 600, p95OverdueSeconds: 600, maxOverdueSeconds: 600 },
    ],
    topLateSymbols: [{ symbol: "BTC", horizon: "1h", n: 4, medianLatencySeconds: 3800, medianExcessSeconds: 200 }],
    recordingActivityByDay: [
      {
        day: "2026-11-18",
        outcomesRecorded: 10,
        firstComputed: "2026-11-18T00:00:00.000Z",
        lastComputed: "2026-11-18T01:00:00.000Z",
      },
    ],
  },
  pseudoReplication: {
    snapshots: 120,
    episodesByG: [
      {
        gapHours: 1,
        snapshotsInWindow: 120,
        episodesTouchingWindow: 40,
        episodesStartedInWindow: 35,
        episodesStartedBeforeWindow: 5,
        episodeToSnapshotRatio: 0.3333,
      },
    ],
    dominantStreams: [{ symbol: "BTC", side: "gainer", n: 20, sharePct: 16.67 }],
    gapDistribution: {
      n: 118,
      minSeconds: 60,
      medianSeconds: 1800,
      p95Seconds: 3600,
      maxSeconds: 7200,
      boundaryRowsUsed: 2,
      buckets: [{ key: "lt-30m", label: "< 30 phút", minSeconds: 0, maxSeconds: 1800, count: 5 }],
    },
  },
  directionalVsEntryAware: {
    directionalSummary: [{ horizon: "1h", nWithClose: 100, nDirectional: 90, wins: 50 }],
    entryAwareReference: { path: "/api/track-record", note: "tham chiếu" },
    populationNote: "hai nguồn khác population",
  },
  limitations: ["giới hạn"],
};

const mockPredictionQuality = {
  version: "prediction-quality-v1",
  generatedAt: "2026-11-19T00:00:00.000Z",
  basis: "full",
  capped: false,
  truncated: false,
  warning: null,
  window: {
    days: 30,
    since: "2026-10-20T00:00:00.000Z",
    until: "2026-11-19T00:00:00.000Z",
    rowsTotal: 120,
    rowsScanned: 120,
    capped: false,
    basis: "full",
  },
  definitions: {
    horizonHours: { "1h": 1 },
    outcomeStatuses: [],
    errorStatus: { status: "ERROR", derivable: false, count: null, note: "" },
    coverageRule: "",
    neutralRule: "",
    gapBuckets: [],
    gapAssumptionHours: [1, 2],
    episodeRule: "",
    boundaryRule: "",
  },
  snapshots: { totalRows: 120, bySide: [], byDaySide: [], byDaySymbolSide: { rows: [], limit: 5000, truncated: false } },
  coverage: {
    horizons: [
      {
        horizon: "1h",
        hours: 1,
        total: 120,
        immature: 10,
        pending: 2,
        matured: 110,
        withOutcome: 108,
        recordedUnverified: 106,
        incomplete: 2,
        coverageRate: 108 / 110,
        closePctNullRate: 2 / 108,
      },
    ],
    error: { derivable: false, count: null, note: "" },
  },
  latency: {
    horizons: [{ horizon: "1h", n: 108, minSeconds: 1, medianSeconds: 40, p95Seconds: 90, maxSeconds: 120, negativeCount: 0 }],
  },
  gaps: {
    n: 118,
    minSeconds: 60,
    medianSeconds: 1800,
    p95Seconds: 3600,
    maxSeconds: 7200,
    boundaryRowsUsed: 2,
    buckets: [{ key: "lt-30m", label: "< 30 phút", minSeconds: 0, maxSeconds: 1800, count: 5 }],
  },
  episodeSensitivity: {
    note: "",
    rows: [
      {
        gapHours: 1,
        snapshotsInWindow: 120,
        episodesTouchingWindow: 40,
        episodesStartedInWindow: 35,
        episodesStartedBeforeWindow: 5,
        avgSnapshotsPerEpisode: 3,
      },
    ],
  },
  limitations: ["giới hạn"],
};

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn(async () => undefined) }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) =>
    queryKey[1] === "radar-metrics"
      ? { data: mockMetrics, isLoading: false, error: null, isFetching: false, refetch: jest.fn() }
      : queryKey[1] === "radar-bias-review"
        ? { data: mockBiasReview, isLoading: false, error: null, isFetching: false, refetch: jest.fn() }
        : queryKey[1] === "radar-prediction-quality"
          ? { data: mockPredictionQuality, isLoading: false, error: null, isFetching: false, refetch: jest.fn() }
          : queryKey[1] === "radar-accuracy-consistency"
            ? { data: mockAccuracyConsistency, isLoading: false, error: null, isFetching: false, refetch: jest.fn() }
            : { data: mockPayload, isLoading: false, error: null },
}));

describe("RadarConfigSection", () => {
  it("chỉ hiện nút Bỏ ghim cho field đang pin và nói rõ Lưu chỉ ghi field khác env", () => {
    const html = renderToStaticMarkup(<RadarConfigSection />);

    expect(html).toContain("Cụm tối đa");
    expect(html).toContain("Webhook alert radar");
    // Chỉ clusterMaxSize đang nằm trong DB → đúng 1 nút bỏ ghim.
    expect((html.match(/Bỏ ghim/g) ?? []).length).toBe(1);
    expect(html).toContain("Lưu chỉ ghi field khác env");
    // Field đang dùng env không có nút bỏ ghim.
    expect((html.match(/>DB</g) ?? []).length).toBe(1);
    expect((html.match(/>env</g) ?? []).length).toBe(1);
  });
});

describe("buildRadarConfigPayload", () => {
  it("chỉ gửi field khác env", () => {
    const payload = buildRadarConfigPayload(
      mockFields,
      { clusterMaxSize: "12", alertWebhookUrl: "" },
      mockPayload.env,
      mockPayload.stored
    );
    expect(payload.values).toEqual({ clusterMaxSize: 12 });
    expect(payload.unpin).toEqual([]);
  });

  it("field pin nhưng giờ bằng env → unpin thay vì ghi lại giá trị env", () => {
    const payload = buildRadarConfigPayload(
      mockFields,
      { clusterMaxSize: "8", alertWebhookUrl: "" },
      mockPayload.env,
      mockPayload.stored
    );
    expect(payload.values).toEqual({});
    expect(payload.unpin).toEqual(["clusterMaxSize"]);
  });

  // Trước đây field có trong `unpin` bị skip vô điều kiện, nên bấm Bỏ ghim rồi
  // sửa ô làm mất giá trị vừa nhập. Giá trị khác env phải thắng ý định unpin cũ.
  it("Bỏ ghim rồi sửa ô → lưu giá trị mới, không bị mất", () => {
    const payload = buildRadarConfigPayload(
      mockFields,
      { clusterMaxSize: "12", alertWebhookUrl: "" },
      mockPayload.env,
      mockPayload.stored,
      ["clusterMaxSize"]
    );
    expect(payload.values).toEqual({ clusterMaxSize: 12 });
    expect(payload.unpin).toEqual([]);
  });

  it("Bỏ ghim và vẫn giữ giá trị env → field được unpin", () => {
    const payload = buildRadarConfigPayload(
      mockFields,
      { clusterMaxSize: "8", alertWebhookUrl: "" },
      mockPayload.env,
      mockPayload.stored,
      ["clusterMaxSize"]
    );
    expect(payload.values).toEqual({});
    expect(payload.unpin).toEqual(["clusterMaxSize"]);
  });

  it("url được trim và chỉ ghim khi khác env", () => {
    const payload = buildRadarConfigPayload(
      mockFields,
      { clusterMaxSize: "8", alertWebhookUrl: " https://hooks.example/x " },
      mockPayload.env,
      mockPayload.stored
    );
    expect(payload.values).toEqual({ alertWebhookUrl: "https://hooks.example/x" });
    expect(payload.unpin).toEqual(["clusterMaxSize"]);
  });

  it("targets: ghim khi khác env, bỏ ghim khi trùng env (không phụ thuộc thứ tự)", () => {
    const fields: RadarConfigField[] = [
      ...mockFields,
      {
        key: "telegramTargets",
        env: "RADAR_TELEGRAM_TARGETS",
        label: "Kênh Telegram",
        hint: "",
        group: "alert",
        type: "targets",
      },
    ];
    const envTargets = [
      { chatId: "-1001", label: "public" },
      { chatId: "-1002", threadId: 42, minScore: 80 },
    ];
    const stored = { ...mockPayload.stored, telegramTargets: envTargets };
    const env = { ...mockPayload.env, telegramTargets: envTargets };
    const sameDifferentOrder = JSON.stringify([...envTargets].reverse());

    const unchanged = buildRadarConfigPayload(
      fields,
      {
        clusterMaxSize: "12",
        alertWebhookUrl: "",
        telegramTargets: sameDifferentOrder,
      },
      env,
      stored
    );
    expect(unchanged.values).toEqual({ clusterMaxSize: 12 });
    expect(unchanged.unpin).toEqual(["telegramTargets"]);

    const changed = buildRadarConfigPayload(
      fields,
      {
        clusterMaxSize: "12",
        alertWebhookUrl: "",
        telegramTargets: JSON.stringify([{ chatId: "-1003", minScore: 90 }]),
      },
      env,
      stored
    );
    expect(changed.values.telegramTargets).toEqual([
      { chatId: "-1003", minScore: 90 },
    ]);
  });

  it("targets: JSON hỏng bị chặn trước khi gọi API", () => {
    const fields: RadarConfigField[] = [
      ...mockFields,
      {
        key: "telegramTargets",
        env: "RADAR_TELEGRAM_TARGETS",
        label: "Kênh Telegram",
        hint: "",
        group: "alert",
        type: "targets",
      },
    ];
    expect(() =>
      buildRadarConfigPayload(
        fields,
        { clusterMaxSize: "8", alertWebhookUrl: "", telegramTargets: "[not json" },
        mockPayload.env,
        {}
      )
    ).toThrow(/JSON không hợp lệ/);
  });

  it("ô số rỗng bị chặn trước khi gọi API", () => {
    expect(() =>
      buildRadarConfigPayload(
        mockFields,
        { clusterMaxSize: "", alertWebhookUrl: "" },
        mockPayload.env,
        mockPayload.stored
      )
    ).toThrow(/phải là số/);
  });
});
