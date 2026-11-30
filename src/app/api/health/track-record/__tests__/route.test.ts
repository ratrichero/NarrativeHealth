// HEALTH-TRACK-01 — check `snapshot`: bản chụp của ngày vừa đóng phải tồn tại
// và verify được (payload khớp hash, head nối đúng bản trước).
//
// Ba trạng thái là ba sự cố khác nhau: thiếu bản chụp = job chưa chạy (warn),
// payload lệch hash = dữ liệu đã công bố bị sửa (fail), head lệch neo = head bị
// sửa (fail). Test mock phần đọc track record/snapshot để chỉ khoá logic check.

import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/db/preflight", () => ({
  preflightTrackRecordSchema: jest.fn(),
}));
jest.mock("@/lib/backtest/track-record-read", () => ({
  readTrackRecord: jest.fn(),
}));
jest.mock("@/lib/backtest/snapshot-store", () => ({
  listSnapshotGaps: jest.fn(),
  readSnapshotDayStatus: jest.fn(),
  readSnapshotFreshness: jest.fn(),
}));
jest.mock("@/lib/utils", () => ({
  getBusinessDate: jest.fn(() => "2026-11-24"),
  getYesterdayBusinessDate: jest.fn(() => "2026-11-23"),
}));

const { preflightTrackRecordSchema } = require("@/lib/db/preflight") as {
  preflightTrackRecordSchema: jest.Mock<() => Promise<unknown>>;
};
const { readTrackRecord } = require("@/lib/backtest/track-record-read") as {
  readTrackRecord: jest.Mock<() => Promise<unknown>>;
};
const { listSnapshotGaps, readSnapshotDayStatus, readSnapshotFreshness } =
  require("@/lib/backtest/snapshot-store") as {
    listSnapshotGaps: jest.Mock<() => Promise<unknown>>;
    readSnapshotDayStatus: jest.Mock<(day: string) => Promise<unknown>>;
    readSnapshotFreshness: jest.Mock<(options: unknown) => Promise<unknown>>;
  };

import { GET } from "../route";

function payload() {
  return {
    payload: {
      summary: { totals: { picks: 12 } },
      freshness: { stale: false, reason: null, pickAgeDays: 1 },
      split: { liveSince: "2026-09-01", liveSinceSource: "env", originSignal: null },
      settlement: { pendingPicks: 0, nextSettlementAt: null },
      meta: {
        metricsVersion: "track-record-v11",
        window: { capped: false, rowsRead: 42, limit: 20000 },
      },
    },
  };
}

type Body = {
  ok: boolean;
  /** Có ở mọi nhánh, kể cả 503 trả sớm khi check `read` fail. */
  status?: string;
  checks: { id: string; status: string; detail: string }[];
};

beforeEach(() => {
  jest.clearAllMocks();
  preflightTrackRecordSchema.mockResolvedValue({ ok: true, missing: [] });
  readTrackRecord.mockResolvedValue(payload());
  readSnapshotDayStatus.mockResolvedValue({
    day: "2026-11-23",
    entry: { day: "2026-11-23", headHash: "a".repeat(64) },
    payloadMatches: true,
    headLinked: true,
    previousDay: "2026-11-22",
  });
  listSnapshotGaps.mockResolvedValue({ missing: [], windowDays: 31, tip: "2026-11-23" });
  readSnapshotFreshness.mockResolvedValue({
    tipDay: "2026-11-23",
    expectedDay: "2026-11-23",
    ageDays: 0,
    maxAgeDays: 1,
    stale: false,
  });
});

describe("GET /api/health/track-record — read fail", () => {
  it("không dựng được payload → 503 kèm status=unhealthy (jq không in null)", async () => {
    readTrackRecord.mockRejectedValue(new Error("connection refused"));

    const response = await GET();
    const body = (await response.json()) as Body;

    expect(response.status).toBe(503);
    expect(body.ok).toBe(false);
    // Nhánh trả sớm phải mang cùng field `status` như nhánh đầy đủ: thiếu nó
    // thì `jq '{status, ...}'` in `null` đúng lúc route đang hỏng nhất.
    expect(body.status).toBe("unhealthy");
    const read = body.checks.find((check) => check.id === "read");
    expect(read?.status).toBe("fail");
    expect(read?.detail).toContain("connection refused");
  });
});

describe("GET /api/health/track-record — snapshot", () => {
  it("bản chụp hôm qua tồn tại và verify được → check ok", async () => {
    const response = await GET();
    const body = (await response.json()) as Body;

    expect(response.status).toBe(200);
    expect(readSnapshotDayStatus).toHaveBeenCalledWith("2026-11-23");
    expect(body.checks.find((check) => check.id === "snapshot")).toMatchObject({
      status: "ok",
    });
    expect(body.checks.find((check) => check.id === "snapshot")?.detail).toContain("2026-11-23");
  });

  it("chưa có bản chụp cho hôm qua → warn, health vẫn 200", async () => {
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: null,
      payloadMatches: null,
      headLinked: null,
      previousDay: null,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(200);
    expect(snapshot?.status).toBe("warn");
    expect(snapshot?.detail).toContain("Chưa có bản chụp");
  });

  it("lỗ giữa chuỗi (ngày thiếu < tip) → warn, health vẫn 200, nêu cách đối chiếu neo", async () => {
    // Đã có bản chụp mới hơn (tip 2026-11-23) mà vẫn thiếu ngày cũ hơn → lịch
    // sửa bị khoét lỗ. Không chốt bù được nên lỗ này vĩnh viễn: để `fail` sẽ
    // thành 503 mãi và làm mute monitor, nên đây là `warn` + chỉ cách đối chiếu
    // với head đã neo ngoài (bộ phát hiện sửa/xoá dữ liệu thật).
    listSnapshotGaps.mockResolvedValue({
      missing: ["2026-11-19", "2026-11-20"],
      windowDays: 31,
      tip: "2026-11-23",
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(snapshot?.status).toBe("warn");
    expect(snapshot?.detail).toContain("Lỗ giữa chuỗi");
    expect(snapshot?.detail).toContain("vĩnh viễn");
    expect(snapshot?.detail).toContain("KHÔNG có bản chụp");
    expect(snapshot?.detail).toContain("2026-11-19");
    expect(snapshot?.detail).toContain("2026-11-20");
    expect(snapshot?.detail).toContain("--anchor-file");
  });

  it("trễ ở đuôi (ngày thiếu sau tip) → warn, health vẫn 200", async () => {
    // Job chưa chạy tới các ngày mới nhất: bản chụp mới nhất cũ hơn hôm qua,
    // các ngày thiếu đều sau tip — chỉ là trễ, không phải lỗ giữa chuỗi.
    listSnapshotGaps.mockResolvedValue({
      missing: ["2026-11-22", "2026-11-23"],
      windowDays: 31,
      tip: "2026-11-21",
    });
    // snapshotDay (2026-11-23) chưa có bản chụp → nhánh đầu (warn) vẫn đúng;
    // lỗ giữa không được coi là fail.
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: null,
      payloadMatches: null,
      headLinked: null,
      previousDay: null,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(200);
    expect(snapshot?.status).toBe("warn");
    expect(snapshot?.detail).toContain("Chưa có bản chụp");
  });

  it("payload lệch payload_hash → fail, health trả 503", async () => {
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "a".repeat(64) },
      payloadMatches: false,
      headLinked: true,
      previousDay: "2026-11-22",
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(503);
    expect(snapshot?.status).toBe("fail");
    expect(snapshot?.detail).toContain("payload_hash");
  });

  it("head_hash không nối đúng neo bản trước → fail", async () => {
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "f".repeat(64) },
      payloadMatches: true,
      headLinked: false,
      previousDay: "2026-11-22",
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(503);
    expect(snapshot?.status).toBe("fail");
    expect(snapshot?.detail).toContain("head_hash");
  });

  it("bản chụp trễ 2 ngày → snapshot-freshness warn, health vẫn 200", async () => {
    // Trượt một lượt refresh là chuyện thường: báo `warn` để người xem, nhưng
    // chưa đáng làm monitor page.
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-21",
      expectedDay: "2026-11-23",
      ageDays: 2,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(200);
    expect(freshness?.status).toBe("warn");
    expect(freshness?.detail).toContain("2026-11-21");
    expect(freshness?.detail).toContain("2 ngày");
  });

  it("bản chụp trễ tới ngưỡng fail → snapshot-freshness fail, health 503", async () => {
    // Monitor chỉ nhìn status code: trễ ≥ 3 ngày phải là 503, nếu không job
    // chốt chết sẽ không bao giờ được báo.
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-18",
      expectedDay: "2026-11-23",
      ageDays: 5,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(freshness?.status).toBe("fail");
    expect(freshness?.detail).toContain("2026-11-18");
    expect(freshness?.detail).toContain("5 ngày");
    expect(freshness?.detail).toContain("đã ngừng chạy");
  });

  it("đúng ngưỡng fail (3 ngày) → fail", async () => {
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-20",
      expectedDay: "2026-11-23",
      ageDays: 3,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(503);
    expect(freshness?.status).toBe("fail");
  });

  it("không đọc được bảng chụp (thiếu migration) → fail", async () => {
    readSnapshotDayStatus.mockRejectedValue(new Error('relation "track_record_snapshots" does not exist'));

    const response = await GET();
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(503);
    expect(snapshot?.status).toBe("fail");
    expect(snapshot?.detail).toContain("0040");
  });
});

describe("GET /api/health/track-record — snapshot-freshness ngưỡng env", () => {
  const savedFailDays = process.env.SNAPSHOT_STALE_FAIL_DAYS;

  beforeEach(() => {
    jest.clearAllMocks();
    preflightTrackRecordSchema.mockResolvedValue({ ok: true, missing: [] });
    readTrackRecord.mockResolvedValue(payload());
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "a".repeat(64) },
      payloadMatches: true,
      headLinked: true,
      previousDay: "2026-11-22",
    });
    listSnapshotGaps.mockResolvedValue({ missing: [], windowDays: 31, tip: "2026-11-23" });
  });

  afterEach(() => {
    if (savedFailDays === undefined) delete process.env.SNAPSHOT_STALE_FAIL_DAYS;
    else process.env.SNAPSHOT_STALE_FAIL_DAYS = savedFailDays;
  });

  it("env nâng ngưỡng lên 5 → trễ 4 ngày vẫn warn", async () => {
    process.env.SNAPSHOT_STALE_FAIL_DAYS = "5";
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-19",
      expectedDay: "2026-11-23",
      ageDays: 4,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(200);
    expect(freshness?.status).toBe("warn");
    expect(freshness?.detail).toContain("4 ngày");
  });

  it("env nâng ngưỡng lên 5 → trễ 5 ngày fail", async () => {
    process.env.SNAPSHOT_STALE_FAIL_DAYS = "5";
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-18",
      expectedDay: "2026-11-23",
      ageDays: 5,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(503);
    expect(freshness?.status).toBe("fail");
    expect(freshness?.detail).toContain("fail từ 5 ngày");
  });

  it("env hỏng → rơi về mặc định 3", async () => {
    process.env.SNAPSHOT_STALE_FAIL_DAYS = "abc";
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-20",
      expectedDay: "2026-11-23",
      ageDays: 3,
      maxAgeDays: 1,
      stale: true,
    });

    const response = await GET();
    const body = (await response.json()) as Body;
    const freshness = body.checks.find((check) => check.id === "snapshot-freshness");

    expect(response.status).toBe(503);
    expect(freshness?.status).toBe("fail");
  });
});

describe("GET /api/health/track-record — anchor", () => {
  const savedEnv = {
    SNAPSHOT_ANCHOR_FILE: process.env.SNAPSHOT_ANCHOR_FILE,
    SNAPSHOT_ANCHOR_ENABLED: process.env.SNAPSHOT_ANCHOR_ENABLED,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    ALERT_EMAIL_FROM: process.env.ALERT_EMAIL_FROM,
    ALERT_EMAIL_TO: process.env.ALERT_EMAIL_TO,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    preflightTrackRecordSchema.mockResolvedValue({ ok: true, missing: [] });
    readTrackRecord.mockResolvedValue(payload());
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "a".repeat(64) },
      payloadMatches: true,
      headLinked: true,
      previousDay: "2026-11-22",
    });
    listSnapshotGaps.mockResolvedValue({ missing: [], windowDays: 31, tip: "2026-11-23" });
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-23",
      expectedDay: "2026-11-23",
      ageDays: 0,
      maxAgeDays: 1,
      stale: false,
    });
    delete process.env.SNAPSHOT_ANCHOR_FILE;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;
    delete process.env.ALERT_EMAIL_FROM;
    delete process.env.ALERT_EMAIL_TO;
    process.env.SNAPSHOT_ANCHOR_ENABLED = "true";
    const { resetSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    resetSnapshotAnchorOutcome();
  });

  it("chưa cấu hình kênh neo lẫn anchor file → warn, health vẫn 200", async () => {
    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(200);
    expect(anchor?.status).toBe("warn");
    expect(anchor?.detail).toContain("Chưa cấu hình");
  });

  it("cấu hình anchor file ghi được → ok", async () => {
    const os = require("node:os") as typeof import("node:os");
    process.env.SNAPSHOT_ANCHOR_FILE = `${os.tmpdir()}/narrative-health-anchor-test.log`;
    const { recordSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    recordSnapshotAnchorOutcome(
      { delivered: 0, anchored: false, skipped: null, fileAnchor: "appended" }
    );

    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(200);
    expect(anchor?.status).toBe("ok");
    expect(anchor?.detail).toContain("anchor file");
  });

  it("cấu hình anchor file nhưng thư mục không tồn tại → fail, health 503", async () => {
    process.env.SNAPSHOT_ANCHOR_FILE = "/nonexistent-dir-narrative-health/anchors.log";

    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(503);
    expect(anchor?.status).toBe("fail");
    expect(anchor?.detail).toContain("SNAPSHOT_ANCHOR_FILE không ghi được");
  });

  it("cấu hình kênh alert đầy đủ → ok", async () => {
    process.env.ALERT_WEBHOOK_URL = "https://example.com/hook";
    const { recordSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    recordSnapshotAnchorOutcome(
      { delivered: 1, anchored: true, skipped: null, fileAnchor: "not-configured" }
    );

    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(200);
    expect(anchor?.status).toBe("ok");
    expect(anchor?.detail).toContain("Webhook");
  });

  it("cấu hình kênh neo thiếu tham số → fail", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "token-only";

    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(503);
    expect(anchor?.status).toBe("fail");
    expect(anchor?.detail).toContain("không đầy đủ");
  });

  it("neo bị tắt bằng env → warn", async () => {
    process.env.SNAPSHOT_ANCHOR_FILE = `${require("node:os").tmpdir()}/x.log`;
    process.env.SNAPSHOT_ANCHOR_ENABLED = "0";

    const response = await GET();
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(200);
    expect(anchor?.status).toBe("warn");
    expect(anchor?.detail).toContain("tắt");
  });
});

describe("GET /api/health/track-record — probe", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    preflightTrackRecordSchema.mockResolvedValue({ ok: true, missing: [] });
    readTrackRecord.mockResolvedValue(payload());
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "a".repeat(64) },
      payloadMatches: true,
      headLinked: true,
      previousDay: "2026-11-22",
    });
    listSnapshotGaps.mockResolvedValue({ missing: [], windowDays: 31, tip: "2026-11-23" });
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-23",
      expectedDay: "2026-11-23",
      ageDays: 0,
      maxAgeDays: 1,
      stale: false,
    });
  });

  it("probe mode chỉ chạy schema, snapshot, snapshot-freshness và không dựng payload", async () => {
    const response = await GET(new Request("http://localhost/api/health/track-record?probe=1"));
    const body = (await response.json()) as Body;

    expect(readTrackRecord).not.toHaveBeenCalled();
    expect(body.checks.map((check) => check.id)).toEqual([
      "schema",
      "snapshot",
      "snapshot-freshness",
    ]);
    expect(response.status).toBe(200);
  });

  it("probe mode qua ?mode=probe cũng bật", async () => {
    const response = await GET(new Request("http://localhost/api/health/track-record?mode=probe"));
    const body = (await response.json()) as Body;

    expect(body.checks.map((check) => check.id)).toEqual([
      "schema",
      "snapshot",
      "snapshot-freshness",
    ]);
  });

  it("probe mode trả 503 khi snapshot fail", async () => {
    readSnapshotDayStatus.mockRejectedValue(new Error('relation "track_record_snapshots" does not exist'));

    const response = await GET(new Request("http://localhost/api/health/track-record?probe=1"));
    const body = (await response.json()) as Body;
    const snapshot = body.checks.find((check) => check.id === "snapshot");

    expect(response.status).toBe(503);
    expect(snapshot?.status).toBe("fail");
  });

  it("không có cờ probe → vẫn chạy bản đầy đủ (có check read)", async () => {
    const response = await GET(new Request("http://localhost/api/health/track-record"));
    const body = (await response.json()) as Body;

    expect(readTrackRecord).toHaveBeenCalled();
    expect(body.checks.some((check) => check.id === "read")).toBe(true);
  });
});

describe("GET /api/health/track-record — anchor outcome", () => {
  const savedEnv = {
    SNAPSHOT_ANCHOR_FILE: process.env.SNAPSHOT_ANCHOR_FILE,
    SNAPSHOT_ANCHOR_ENABLED: process.env.SNAPSHOT_ANCHOR_ENABLED,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    ALERT_EMAIL_FROM: process.env.ALERT_EMAIL_FROM,
    ALERT_EMAIL_TO: process.env.ALERT_EMAIL_TO,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const { resetSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    resetSnapshotAnchorOutcome();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    preflightTrackRecordSchema.mockResolvedValue({ ok: true, missing: [] });
    readTrackRecord.mockResolvedValue(payload());
    readSnapshotDayStatus.mockResolvedValue({
      day: "2026-11-23",
      entry: { day: "2026-11-23", headHash: "a".repeat(64) },
      payloadMatches: true,
      headLinked: true,
      previousDay: "2026-11-22",
    });
    listSnapshotGaps.mockResolvedValue({ missing: [], windowDays: 31, tip: "2026-11-23" });
    readSnapshotFreshness.mockResolvedValue({
      tipDay: "2026-11-23",
      expectedDay: "2026-11-23",
      ageDays: 0,
      maxAgeDays: 1,
      stale: false,
    });
    delete process.env.SNAPSHOT_ANCHOR_FILE;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;
    delete process.env.ALERT_EMAIL_FROM;
    delete process.env.ALERT_EMAIL_TO;
    process.env.SNAPSHOT_ANCHOR_ENABLED = "true";
    const { resetSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    resetSnapshotAnchorOutcome();
  });

  it("kênh đã cấu hình nhưng lần neo gần nhất thất bại → fail, health 503", async () => {
    process.env.ALERT_WEBHOOK_URL = "https://example.com/hook";
    const { recordSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    recordSnapshotAnchorOutcome(
      { delivered: 0, anchored: false, skipped: "error", fileAnchor: "not-configured" }
    );

    const response = await GET(new Request("http://localhost/api/health/track-record"));
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(503);
    expect(anchor?.status).toBe("fail");
    expect(anchor?.detail).toContain("thất bại");
  });

  it("kênh đã cấu hình nhưng chưa từng neo → warn, health vẫn 200", async () => {
    process.env.ALERT_WEBHOOK_URL = "https://example.com/hook";

    const response = await GET(new Request("http://localhost/api/health/track-record"));
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(200);
    expect(anchor?.status).toBe("warn");
    expect(anchor?.detail).toContain("chưa từng");
  });

  it("anchor file configured nhưng lần neo file lỗi → fail", async () => {
    const os = require("node:os") as typeof import("node:os");
    process.env.SNAPSHOT_ANCHOR_FILE = `${os.tmpdir()}/narrative-health-anchor-test.log`;
    const { recordSnapshotAnchorOutcome } = require("@/lib/backtest/snapshot-anchor");
    recordSnapshotAnchorOutcome(
      { delivered: 0, anchored: false, skipped: null, fileAnchor: "error" }
    );

    const response = await GET(new Request("http://localhost/api/health/track-record"));
    const body = (await response.json()) as Body;
    const anchor = body.checks.find((check) => check.id === "anchor");

    expect(response.status).toBe(503);
    expect(anchor?.status).toBe("fail");
    expect(anchor?.detail).toContain("thất bại");
  });
});
