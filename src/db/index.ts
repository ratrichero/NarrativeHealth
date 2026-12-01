import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL?.replace(
  "postgresql+asyncpg://",
  "postgresql://"
);

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

function intEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    // POOL-LIMIT: mặc định của pg là 10 nhưng không có timeout — một câu query
    // treo sẽ giữ connection vĩnh viễn và làm cạn pool. Đặt trần rõ ràng để
    // request khác fail nhanh thay vì xếp hàng vô hạn.
    max: intEnv("PG_POOL_MAX", 10),
    idleTimeoutMillis: intEnv("PG_IDLE_TIMEOUT_MS", 30_000),
    connectionTimeoutMillis: intEnv("PG_CONNECT_TIMEOUT_MS", 10_000),
    statement_timeout: intEnv("PG_STATEMENT_TIMEOUT_MS", 30_000),
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool, { schema });

export * from "./schema";
