#!/usr/bin/env node
/**
 * Kiểm tra end-to-end scheduler + audit trên server đã deploy.
 *
 *   ADMIN_COOKIE='nhd_session=...' node scripts/ops/verify-scheduler-audit.mjs
 *   node scripts/ops/verify-scheduler-audit.mjs \
 *     --base-url=http://127.0.0.1:3000 --cookie='nhd_session=...'
 *
 * - Đọc SCHEDULER_CATALYST_TOKEN và DATABASE_URL từ .env (hoặc process env).
 * - Gọi một route scheduler: POST /api/catalyst/sync.
 * - Với cookie admin: chạy POST /api/admin/alerts/evaluate?dryRun=1, lấy
 *   x-request-id của response rồi in row admin_audit_log khớp id đó.
 *
 * Exit 1 khi thiếu biến, route lỗi, hoặc không thấy row audit.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const argv = process.argv.slice(2);
function opt(name, fallback = "") {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return fallback;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const envFile = path.resolve(opt("env-file", path.join(root, ".env")));
const fileEnv = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};
const env = (key) => String(process.env[key] ?? fileEnv[key] ?? "").trim();

const baseUrl = opt("base-url", process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/+$/,
  ""
);

let cookie = opt("cookie", process.env.ADMIN_COOKIE ?? "").trim();
if (cookie && !cookie.includes("=")) cookie = `nhd_session=${cookie}`;

let failed = false;
const pass = (msg) => console.log(`PASS  ${msg}`);
const fail = (msg) => {
  failed = true;
  console.error(`FAIL  ${msg}`);
};
const info = (msg) => console.log(`      ${msg}`);
const short = (text, max = 300) => String(text ?? "").replace(/\s+/g, " ").slice(0, max);

async function call(pathname, init = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Không phải JSON — giữ nguyên text để in lỗi.
  }
  return { res, body, text };
}

async function auditRows(databaseUrl, requestId) {
  const client = new pg.Client({
    connectionString: databaseUrl.replace(/^postgresql\+asyncpg:\/\//, "postgresql://"),
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  });
  await client.connect();
  try {
    const { rows } = await client.query(
      `select created_at, actor, action, entity_type, entity_id, request_id, detail
         from admin_audit_log
        where request_id = $1
        order by created_at desc
        limit 5`,
      [requestId]
    );
    return rows;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  console.log(`\n== Scheduler (${baseUrl}) ==`);
  try {
    const health = await call("/api/health");
    if (health.res.ok && health.body?.scheduler) {
      const s = health.body.scheduler;
      info(
        `health: stalled=${s.stalled} lastSuccessAt=${s.lastSuccessAt ?? "—"} job=${s.jobName ?? "—"}`
      );
    } else {
      fail(`GET /api/health -> ${health.res.status}: ${short(health.text)}`);
    }
  } catch (error) {
    fail(`GET /api/health lỗi: ${error instanceof Error ? error.message : error}`);
  }

  const token = env("SCHEDULER_CATALYST_TOKEN");
  if (!token) {
    fail("SCHEDULER_CATALYST_TOKEN chưa có trong .env hoặc process env");
  } else {
    try {
      const sync = await call("/api/catalyst/sync", {
        method: "POST",
        headers: { "X-Scheduler-Token": token },
      });
      const requestId = sync.res.headers.get("x-request-id");
      if (sync.res.ok) {
        pass(`POST /api/catalyst/sync -> ${sync.res.status}`);
      } else {
        fail(`POST /api/catalyst/sync -> ${sync.res.status}: ${short(sync.text)}`);
      }
      info(`x-request-id: ${requestId ?? "—"}`);
    } catch (error) {
      fail(`POST /api/catalyst/sync lỗi: ${error instanceof Error ? error.message : error}`);
    }
  }

  console.log("\n== Admin audit ==");
  if (!cookie) {
    fail("thiếu cookie admin — đặt ADMIN_COOKIE='nhd_session=...' hoặc --cookie='...'");
    return;
  }

  let requestId = "";
  try {
    const dry = await call("/api/admin/alerts/evaluate?dryRun=1", {
      method: "POST",
      headers: { cookie },
    });
    requestId = dry.res.headers.get("x-request-id") ?? "";
    if (!dry.res.ok) {
      fail(
        `POST /api/admin/alerts/evaluate?dryRun=1 -> ${dry.res.status}: ${short(dry.text)}`
      );
    } else if (dry.body?.data?.dryRun !== true) {
      fail(`response thiếu dryRun:true: ${short(dry.text)}`);
    } else {
      pass(`POST /api/admin/alerts/evaluate?dryRun=1 -> ${dry.res.status} (dryRun)`);
    }
    info(`x-request-id: ${requestId || "—"}`);
  } catch (error) {
    fail(`POST /api/admin/alerts/evaluate lỗi: ${error instanceof Error ? error.message : error}`);
  }

  if (!requestId) {
    fail("response không có header x-request-id");
    return;
  }

  const databaseUrl = env("DATABASE_URL");
  if (!databaseUrl) {
    fail("DATABASE_URL chưa có trong .env hoặc process env");
    return;
  }

  try {
    const rows = await auditRows(databaseUrl, requestId);
    if (rows.length === 0) {
      fail(`không có row admin_audit_log nào với request_id=${requestId}`);
    } else {
      pass(`admin_audit_log có ${rows.length} row với request_id=${requestId}`);
      for (const row of rows) {
        info(
          `created_at=${row.created_at?.toISOString?.() ?? row.created_at} ` +
            `actor=${row.actor ?? "—"} action=${row.action ?? "—"} ` +
            `entity=${row.entity_type ?? "—"}:${row.entity_id ?? "—"}`
        );
        info(`detail=${short(JSON.stringify(row.detail), 400)}`);
      }
    }
  } catch (error) {
    fail(
      `không đọc được admin_audit_log: ${error instanceof Error ? error.message : error}`
    );
  }
}

try {
  await main();
} catch (error) {
  fail(`lỗi không mong đợi: ${error instanceof Error ? error.stack ?? error.message : error}`);
}

if (failed) {
  console.error("\nKết quả: FAIL");
  process.exit(1);
}
console.log("\nKết quả: xác nhận scheduler + audit request_id.");
