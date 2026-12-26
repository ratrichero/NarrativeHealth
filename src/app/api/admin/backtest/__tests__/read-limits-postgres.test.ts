// NH-03C Phase B — ordering + limits metadata trên Postgres thật (PGlite).
// Không đổi population/cutoff/công thức: chỉ khóa rằng mỗi route trả metadata
// `limits`/`window` đúng population trước LIMIT, thứ tự ổn định và kết quả
// tất định giữa hai lần gọi.

import { NextRequest } from "next/server";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";

let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

import { GET as healthPowerGET } from "../health-power/route";
import { GET as signalQualityGET } from "../signal-quality/route";
import { GET as setupPerformanceGET } from "../setup-performance/route";

jest.setTimeout(120_000);

let client: PGlite;

const DDL = `
  CREATE TABLE health_scores (
    id serial PRIMARY KEY,
    coin_id integer NOT NULL,
    date date NOT NULL,
    health_score real NOT NULL,
    score_change real
  );
  CREATE TABLE features (
    id serial PRIMARY KEY,
    coin_id integer NOT NULL,
    date date NOT NULL,
    trend_score real,
    volume_score real,
    momentum_score real
  );
  CREATE TABLE recommendations (
    id serial PRIMARY KEY,
    coin_id integer NOT NULL,
    date date NOT NULL,
    signal varchar(30) NOT NULL
  );
  CREATE TABLE market_price_daily (
    id serial PRIMARY KEY,
    coin_id integer NOT NULL,
    date date NOT NULL,
    close numeric(24,8) NOT NULL
  );
  CREATE TABLE top_recommendation_picks (
    id serial PRIMARY KEY,
    data_date date NOT NULL,
    coin_id integer NOT NULL,
    symbol varchar(20) NOT NULL,
    direction varchar(10) NOT NULL,
    signal varchar(30) NOT NULL,
    health_score real,
    pick_kind varchar(20) NOT NULL DEFAULT 'GENUINE',
    has_setup boolean NOT NULL DEFAULT false,
    entry_mid numeric(24,8),
    stop_loss numeric(24,8),
    backtest_status varchar(20) NOT NULL DEFAULT 'PENDING',
    backtest_outcome varchar(20),
    backtest_exit_r real,
    backtest_hit_day integer,
    backtest_mfe_pct real,
    backtest_mae_pct real,
    backtest_entry_filled boolean,
    backtest_horizon_days integer,
    backtest_evaluated_at timestamp,
    repeat_count integer NOT NULL DEFAULT 1
  );
`;

function isoDay(offsetDays: number): string {
  return new Date(Date.now() - offsetDays * 86_400_000).toISOString().slice(0, 10);
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(DDL);
  mockDbInstance = drizzle(client, { schema });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query(
    "TRUNCATE health_scores, features, recommendations, market_price_daily, top_recommendation_picks RESTART IDENTITY"
  );
});

describe("NH-03C Phase B — backtest read limits metadata", () => {
  test("health-power: ORDER BY ổn định + limits đúng population trước LIMIT", async () => {
    const date = isoDay(1);
    // 2 health rows (một row không có feature vẫn thuộc population scores).
    await client.query(
      `INSERT INTO health_scores (coin_id, date, health_score, score_change)
       VALUES (1, $1, 70, 1), (2, $1, 55, -1)`,
      [date]
    );
    await client.query(
      `INSERT INTO features (coin_id, date, trend_score, volume_score, momentum_score)
       VALUES (1, $1, 60, 50, 40)`,
      [date]
    );
    // Giá chỉ có cho coin 1.
    await client.query(
      `INSERT INTO market_price_daily (coin_id, date, close) VALUES (1, $1, 100)`,
      [date]
    );

    const res = await healthPowerGET(
      new NextRequest("http://localhost/api/admin/backtest/health-power?daysBack=90")
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.totalSamples).toBeGreaterThan(0);
    expect(json.data.limits).toEqual({
      scores: {
        limit: 60000,
        rowsTotal: 2,
        rowsScanned: 2,
        capped: false,
        basis: "date DESC, coin_id ASC",
      },
      prices: {
        limit: 300000,
        rowsTotal: 1,
        rowsScanned: 1,
        capped: false,
        basis: "coin_id ASC, date ASC",
      },
    });

    const second = await (
      await healthPowerGET(
        new NextRequest("http://localhost/api/admin/backtest/health-power?daysBack=90")
      )
    ).json();
    expect(second.data).toEqual(json.data);
  });

  test("health-power: không có health score → limits vẫn có shape và giá trị 0", async () => {
    const res = await healthPowerGET(
      new NextRequest("http://localhost/api/admin/backtest/health-power?daysBack=90")
    );
    const json = await res.json();
    expect(json.data.totalSamples).toBe(0);
    expect(json.data.limits.scores).toMatchObject({
      limit: 60000,
      rowsTotal: 0,
      rowsScanned: 0,
      capped: false,
    });
    expect(json.data.limits.prices).toMatchObject({
      limit: 300000,
      rowsTotal: 0,
      rowsScanned: 0,
      capped: false,
    });
  });

  test("signal-quality: ORDER BY ổn định + limits đúng population trước LIMIT", async () => {
    const date = isoDay(1);
    await client.query(
      `INSERT INTO health_scores (coin_id, date, health_score, score_change)
       VALUES (1, $1, 70, 1), (2, $1, 55, -1)`,
      [date]
    );
    await client.query(
      `INSERT INTO recommendations (coin_id, date, signal)
       VALUES (1, $1, 'WATCH'), (2, $1, 'OBSERVE')`,
      [date]
    );
    // Population prices = mọi row của các coin trong tập rows (kể cả ngày cũ,
    // vì route hiện không lọc cận ngày — NH-03C không đổi population).
    await client.query(
      `INSERT INTO market_price_daily (coin_id, date, close)
       VALUES (1, $1, 100), (2, $1, 200), (2, $2, 190)`,
      [date, isoDay(30)]
    );

    const res = await signalQualityGET(
      new NextRequest("http://localhost/api/admin/backtest/signal-quality?daysBack=120")
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.totalSamples).toBe(2);
    expect(json.data.limits).toEqual({
      rows: {
        limit: 60000,
        rowsTotal: 2,
        rowsScanned: 2,
        capped: false,
        basis: "date DESC, coin_id ASC",
      },
      prices: {
        limit: 300000,
        rowsTotal: 3,
        rowsScanned: 3,
        capped: false,
        basis: "coin_id ASC, date ASC",
      },
    });
  });

  test("setup-performance: ORDER BY data_date DESC, id DESC + window metadata đúng population trước filter", async () => {
    const cutoff = "2026-12-01";
    await client.query(
      `INSERT INTO top_recommendation_picks
         (data_date, coin_id, symbol, direction, signal, health_score, pick_kind, has_setup,
          entry_mid, stop_loss, backtest_status, backtest_outcome, backtest_exit_r,
          backtest_horizon_days, backtest_evaluated_at)
       VALUES
         ('2026-11-01', 1, 'OLD', 'BULLISH', 'WATCH', 70, 'GENUINE', true, 100, 90, 'SKIPPED', 'NO_SETUP', NULL, 14, $1),
         ('2026-12-20', 1, 'AAA', 'BULLISH', 'WATCH', 70, 'GENUINE', true, 100, 90, 'SKIPPED', 'NO_SETUP', NULL, 14, $1),
         ('2026-12-21', 1, 'BBB', 'BULLISH', 'WATCH', 70, 'GENUINE', true, 100, 90, 'SKIPPED', 'NO_SETUP', NULL, 14, $1),
         ('2026-12-22', 1, 'CCC', 'BULLISH', 'WATCH', 70, 'FILL_LONG', true, 100, 90, 'SKIPPED', 'NO_SETUP', NULL, 14, $1),
         ('2026-12-23', 1, 'DDD', 'BULLISH', 'WATCH', 70, 'GENUINE', false, 100, 90, 'SKIPPED', 'NO_SETUP', NULL, 14, $1)`,
      [new Date().toISOString()]
    );

    const res = await setupPerformanceGET(
      new NextRequest(
        `http://localhost/api/admin/backtest/setup-performance?all=1&from=${cutoff}`
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);

    // rowsTotal/rowsScanned = population query trước filter includeAll/GENUINE.
    expect(json.data.window).toEqual({
      from: cutoff,
      limit: 4000,
      rowsTotal: 4,
      rowsScanned: 4,
      capped: false,
      basis: "data_date DESC, id DESC",
    });
    expect(json.data.totalPicks).toBe(4);
    // Thứ tự ổn định data_date DESC, id DESC.
    expect(json.data.picks.map((p: { symbol: string }) => p.symbol)).toEqual([
      "DDD",
      "CCC",
      "BBB",
      "AAA",
    ]);

    const filtered = await (
      await setupPerformanceGET(
        new NextRequest(
          `http://localhost/api/admin/backtest/setup-performance?from=${cutoff}`
        )
      )
    ).json();
    // Không đổi filter mặc định GENUINE + hasSetup: chỉ BBB và AAA.
    expect(filtered.data.totalPicks).toBe(2);
    expect(filtered.data.picks.map((p: { symbol: string }) => p.symbol)).toEqual([
      "BBB",
      "AAA",
    ]);
    expect(filtered.data.window.rowsTotal).toBe(4);
  });
});
