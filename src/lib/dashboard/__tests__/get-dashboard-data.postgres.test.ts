// DASHBOARD-SQL — open picks và digest chạy câu SQL thật trên Postgres in-memory
// (PGlite), thay `@/db` bằng drizzle/PGlite. Test khoá đúng phần unit test
// không chạm tới: lọc pick theo GENUINE/PENDING/14 ngày, lấy close mới nhất mỗi
// coin, limit 6, và digest đọc app_settings + catalyst_events thật.
//
// PHẢI chạy qua `npm test` (NODE_OPTIONS=--experimental-vm-modules): PGlite nạp
// WASM bằng dynamic import.

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";

let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

import { buildDigest, loadOpenPickOutcomes, loadOpenPicks } from "../get-dashboard-data";
import type { NarrativeSummary } from "@/types";

jest.setTimeout(30_000);

// DDL tối thiểu, chỉ các cột module dashboard đọc/ghi. Giữ đúng tên bảng/cột
// với `src/db/schema.ts`; không chạy migration đầy đủ vì test này không kiểm
// migration (đã có test riêng cho migration).
const DDL = `
  CREATE TABLE app_settings (
    key varchar(100) PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE catalyst_events (
    id bigserial PRIMARY KEY,
    type varchar(24) NOT NULL,
    source varchar(32) NOT NULL,
    external_id varchar(200) NOT NULL,
    title varchar(300) NOT NULL,
    source_url text NOT NULL,
    symbols jsonb NOT NULL,
    published_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE top_recommendation_picks (
    id serial PRIMARY KEY,
    data_date date NOT NULL,
    coin_id integer NOT NULL,
    symbol varchar(20) NOT NULL,
    slot integer NOT NULL DEFAULT 0,
    pick_kind varchar(20) NOT NULL DEFAULT 'GENUINE',
    direction varchar(10) NOT NULL,
    signal varchar(30) NOT NULL,
    has_setup boolean NOT NULL DEFAULT false,
    entry_mid decimal(24,8),
    tp1 decimal(24,8),
    stop_loss decimal(24,8),
    backtest_status varchar(20) NOT NULL DEFAULT 'PENDING'
  );
  CREATE TABLE market_price_daily (
    id serial PRIMARY KEY,
    coin_id integer NOT NULL,
    date date NOT NULL,
    close decimal(24,8) NOT NULL
  );
`;

let client: PGlite;
let pg: ReturnType<typeof drizzle>;

const DATA_DATE = "2026-11-20";
const TODAY = "2026-11-22";

interface PickInput {
  coinId: number;
  symbol: string;
  slot?: number;
  pickKind?: string;
  direction?: string;
  hasSetup?: boolean;
  entryMid?: number | null;
  tp1?: number | null;
  stopLoss?: number | null;
  backtestStatus?: string;
  dataDate?: string;
}

async function addPick(pick: PickInput) {
  await client.query(
    `INSERT INTO top_recommendation_picks
       (data_date, coin_id, symbol, slot, pick_kind, direction, signal, has_setup,
        entry_mid, tp1, stop_loss, backtest_status)
     VALUES ($1::date, $2, $3, $4, $5, $6, 'momentum', $7, $8, $9, $10, $11)`,
    [
      pick.dataDate ?? DATA_DATE,
      pick.coinId,
      pick.symbol,
      pick.slot ?? 1,
      pick.pickKind ?? "GENUINE",
      pick.direction ?? "BULLISH",
      pick.hasSetup ?? true,
      pick.entryMid === undefined ? 100 : pick.entryMid,
      pick.tp1 === undefined ? 110 : pick.tp1,
      pick.stopLoss === undefined ? 95 : pick.stopLoss,
      pick.backtestStatus ?? "PENDING",
    ]
  );
}

async function addClose(coinId: number, date: string, close: number) {
  await client.query(
    "INSERT INTO market_price_daily (coin_id, date, close) VALUES ($1, $2::date, $3)",
    [coinId, date, close]
  );
}

function narrative(
  id: number,
  name: string,
  healthScore: number | null,
  scoreChange: number | null
): NarrativeSummary {
  return {
    id,
    name,
    healthScore,
    previousScore: healthScore != null && scoreChange != null ? healthScore - scoreChange : null,
    scoreChange,
    status: null,
    coinCount: 1,
    topCoin: null,
    weakestCoin: null,
    avgConfidence: null,
    signal: null,
  };
}

function clusterEntry(id: string, label: string, leader: string, avgChangePct: number) {
  return {
    clusterId: id,
    label,
    size: 2,
    leader,
    avgChangePct,
    direction: "up",
    members: ["AAA", "BBB"],
    at: "2026-11-20T00:00:00.000Z",
    side: "gainer",
  };
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(DDL);
  pg = drizzle(client, { schema });
  mockDbInstance = pg;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(
    "TRUNCATE top_recommendation_picks, market_price_daily, catalyst_events, app_settings RESTART IDENTITY"
  );
});

describe("loadOpenPicks — SQL thật", () => {
  test("chỉ lấy GENUINE + PENDING + hasSetup trong 14 ngày, dùng close mới nhất", async () => {
    await addPick({ coinId: 1, symbol: "AAA", entryMid: 100, tp1: 110, stopLoss: 95 });
    await addPick({ coinId: 2, symbol: "FILL", pickKind: "FILL_LONG" });
    await addPick({ coinId: 3, symbol: "NOSETUP", hasSetup: false });
    await addPick({ coinId: 4, symbol: "SETTLED", backtestStatus: "TP1_WIN" });
    await addPick({ coinId: 5, symbol: "OLD", dataDate: "2026-11-05" });
    // Giá cũ 90 không được chọn; close mới nhất 105 mới là giá hiện tại.
    await addClose(1, "2026-11-19", 90);
    await addClose(1, "2026-11-20", 105);

    const { picks, anomalies } = await loadOpenPicks(DATA_DATE, TODAY);

    expect(anomalies).toBe(0);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({
      symbol: "AAA",
      entryMid: 100,
      currentPrice: 105,
      pctFromEntry: 5,
      pnlPct: 5,
      daysOpen: 2,
    });
  });

  test("ẩn giá lệch >4× và setup ngược chiều, đếm vào anomalies", async () => {
    await addPick({ coinId: 1, symbol: "DRIFT", entryMid: 100, tp1: 110, stopLoss: 95 });
    await addPick({ coinId: 2, symbol: "INVERT", entryMid: 100, tp1: 90, stopLoss: 95 });
    await addPick({ coinId: 3, symbol: "OK", entryMid: 100, tp1: 110, stopLoss: 95 });
    await addClose(1, DATA_DATE, 500);
    await addClose(3, DATA_DATE, 104);

    const { picks, anomalies } = await loadOpenPicks(DATA_DATE, TODAY);

    expect(picks.map((p) => p.symbol)).toEqual(["OK"]);
    expect(anomalies).toBe(2);
  });

  test("BEARISH đảo dấu P&L nhưng vẫn giữ pctFromEntry thô", async () => {
    await addPick({
      coinId: 1,
      symbol: "SHORT",
      direction: "BEARISH",
      entryMid: 100,
      tp1: 80,
      stopLoss: 110,
    });
    await addClose(1, DATA_DATE, 90);

    const { picks } = await loadOpenPicks(DATA_DATE, TODAY);

    expect(picks[0].pctFromEntry).toBe(-10);
    expect(picks[0].pnlPct).toBe(10);
  });

  test("thiếu giá thì vẫn giữ pick nhưng P&L null", async () => {
    await addPick({ coinId: 1, symbol: "NOPRICE" });

    const { picks } = await loadOpenPicks(DATA_DATE, TODAY);

    expect(picks).toHaveLength(1);
    expect(picks[0].currentPrice).toBeNull();
    expect(picks[0].pnlPct).toBeNull();
  });

  test("đếm outcome đã chốt trong cùng cửa sổ 14 ngày, bỏ PENDING và pick cũ", async () => {
    await addPick({ coinId: 1, symbol: "TP1", backtestStatus: "TP1_WIN" });
    await addPick({ coinId: 2, symbol: "TP2", backtestStatus: "TP2_WIN" });
    await addPick({ coinId: 3, symbol: "SL", backtestStatus: "SL_LOSS" });
    await addPick({ coinId: 4, symbol: "EXP", backtestStatus: "EXPIRED" });
    await addPick({ coinId: 5, symbol: "PENDING", backtestStatus: "PENDING" });
    await addPick({ coinId: 6, symbol: "OLDWIN", dataDate: "2026-11-05", backtestStatus: "TP1_WIN" });

    await expect(loadOpenPickOutcomes(DATA_DATE)).resolves.toEqual({
      tp1: 1,
      tp2: 1,
      sl: 1,
      expired: 1,
      total: 4,
    });
  });

  test("giới hạn 6 pick, ưu tiên ngày mới rồi slot", async () => {
    for (let slot = 1; slot <= 7; slot += 1) {
      await addPick({ coinId: slot, symbol: `S${slot}`, slot });
    }
    await addPick({ coinId: 99, symbol: "OLD", slot: 0, dataDate: "2026-11-19" });

    const { picks } = await loadOpenPicks(DATA_DATE, TODAY);

    expect(picks).toHaveLength(6);
    expect(picks.map((p) => p.symbol)).toEqual(["S1", "S2", "S3", "S4", "S5", "S6"]);
  });
});

describe("buildDigest — SQL thật", () => {
  test("ghép narrative, cụm mới và catalyst 48h theo đúng thứ tự", async () => {
    const batches = [
      {
        side: "gainer",
        at: "2026-11-19T00:00:00.000Z",
        clusters: [clusterEntry("c1", "Cụm AI", "AAA", 4)],
      },
      {
        side: "gainer",
        at: "2026-11-20T00:00:00.000Z",
        clusters: [
          clusterEntry("c1", "Cụm AI", "AAA", 4),
          clusterEntry("c2", "Cụm DeFi", "CCC", 6),
        ],
      },
    ];
    await client.query("INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)", [
      "radar.cluster.history",
      JSON.stringify(batches),
    ]);
    await client.query(
      `INSERT INTO catalyst_events
         (type, source, external_id, title, source_url, symbols, published_at, expires_at)
       VALUES ($1, 'binance', $2, $3, 'https://example.com', $4::jsonb, $5::timestamptz, now())`,
      ["listing", "e1", "AAA niêm yết", JSON.stringify(["AAA", "BBB", "CCC", "DDD"]), new Date()]
    );

    const items = await buildDigest(
      [narrative(1, "AI", 72, 3), narrative(2, "DeFi", 60, -1)],
      DATA_DATE
    );

    expect(items[0]).toMatchObject({ kind: "narrative", href: "/narrative/1" });
    expect(items[0].text).toContain("AI tăng 3.0 điểm");
    expect(items[1]).toMatchObject({ kind: "cluster", href: "/radar" });
    expect(items[1].text).toBe("Cụm DeFi mới xuất hiện (2 coin, leader CCC).");
    expect(items[2]).toMatchObject({ kind: "catalyst", href: "/radar" });
    expect(items[2].text).toContain("listing · AAA, BBB, CCC — AAA niêm yết");
  });

  test("xếp narrative theo mức đổi tuyệt đối và bỏ narrative <2 điểm", async () => {
    const items = await buildDigest(
      [narrative(1, "Tăng", 70, 3), narrative(2, "Giảm", 55, -5), narrative(3, "Nhỏ", 50, 1)],
      DATA_DATE
    );

    expect(items.map((item) => item.text)).toEqual([
      "Giảm giảm 5.0 điểm sức khoẻ (còn 55).",
      "Tăng tăng 3.0 điểm sức khoẻ (còn 70).",
    ]);
  });

  test("app_settings hỏng hoặc catalyst cũ không làm sập digest", async () => {
    await client.query("INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)", [
      "radar.cluster.history",
      JSON.stringify({ not: "an array" }),
    ]);
    await client.query(
      `INSERT INTO catalyst_events
         (type, source, external_id, title, source_url, symbols, published_at, expires_at)
       VALUES ('news', 'rss', 'old', 'Tin cũ', 'https://example.com', '[]'::jsonb,
               now() - interval '49 hours', now())`
    );

    const items = await buildDigest([], DATA_DATE);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "narrative", href: "/radar" });
    expect(items[0].text).toBe(`Chưa có thay đổi đáng chú ý cho ngày dữ liệu ${DATA_DATE}.`);
  });

  test("khử catalyst trùng title sau khi lấy 6 tin mới nhất", async () => {
    for (const [externalId, title] of [
      ["a1", "Tin A"],
      ["a2", "Tin A"],
      ["b1", "Tin B"],
    ]) {
      await client.query(
        `INSERT INTO catalyst_events
           (type, source, external_id, title, source_url, symbols, published_at, expires_at)
         VALUES ('news', 'rss', $1, $2, 'https://example.com', '[]'::jsonb, now(), now())`,
        [externalId, title]
      );
    }

    const items = await buildDigest([], DATA_DATE);

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.text).sort()).toEqual([
      "news — Tin A",
      "news — Tin B",
    ]);
  });

  test("tối đa 5 item, ưu tiên narrative rồi cụm trước catalyst", async () => {
    const batches = [
      {
        side: "gainer",
        at: "2026-11-19T00:00:00.000Z",
        clusters: [clusterEntry("c1", "Cụm AI", "AAA", 4)],
      },
      {
        side: "gainer",
        at: "2026-11-20T00:00:00.000Z",
        clusters: [
          clusterEntry("c1", "Cụm AI", "AAA", 4),
          clusterEntry("c2", "Cụm DeFi", "CCC", 6),
          clusterEntry("c3", "Cụm L2", "DDD", 8),
        ],
      },
    ];
    await client.query("INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)", [
      "radar.cluster.history",
      JSON.stringify(batches),
    ]);
    for (const externalId of ["e1", "e2"]) {
      await client.query(
        `INSERT INTO catalyst_events
           (type, source, external_id, title, source_url, symbols, published_at, expires_at)
         VALUES ('news', 'rss', $1, $2, 'https://example.com', '[]'::jsonb, now(), now())`,
        [externalId, `Tin ${externalId}`]
      );
    }

    const items = await buildDigest(
      [narrative(1, "AI", 72, 3), narrative(2, "L2", 65, -3), narrative(3, "DeFi", 60, 2)],
      DATA_DATE
    );

    expect(items).toHaveLength(5);
    expect(items.slice(0, 3).every((item) => item.kind === "narrative")).toBe(true);
    // Cụm chiếm 2 slot cuối; catalyst bị cắt dù mới hơn.
    expect(items.slice(3).every((item) => item.kind === "cluster")).toBe(true);
  });
});
