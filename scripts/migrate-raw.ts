// Raw SQL migration runner for the smart deploy script (no psql needed —
// uses the pg driver already installed). Every migration file in
// drizzle/migrations/*.sql is idempotent (CREATE TABLE IF NOT EXISTS /
// ADD COLUMN IF NOT EXISTS ...), so re-running the whole set is safe; the
// sha256 of each applied file is recorded in _raw_migrations to skip work
// and to re-run a file when its content changes.
// Load .env explicitly - bare VPSes do not inject env vars into scripts
// (unlike managed dev environments), and this runner depends on the DB URL.
import "dotenv/config";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Pool } from "pg";

const dir = "drizzle/migrations";
const databaseUrl = process.env.DATABASE_URL?.replace(
  "postgresql+asyncpg://",
  "postgresql://"
);
if (!databaseUrl) {
  console.error("DATABASE_URL not set");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 15000 });

// CREATE INDEX CONCURRENTLY cannot run inside a transaction block. A multi
// statement simple query is wrapped in an implicit transaction by PostgreSQL,
// so concurrent index migrations must contain exactly one statement and run
// on a dedicated connection with statement_timeout disabled (large tables).
function countStatements(sql: string): number {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "");
  return stripped.split(";").filter((part) => part.trim().length > 0).length;
}

async function main() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _raw_migrations (
      filename VARCHAR(200) PRIMARY KEY,
      hash VARCHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const { rows: applied } = await pool.query(
    "SELECT filename, hash FROM _raw_migrations"
  );
  const appliedMap = new Map(applied.map((r) => [r.filename as string, r.hash as string]));

  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  let ran = 0;
  let failed = 0;
  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8");
    const hash = createHash("sha256").update(sql).digest("hex");
    if (appliedMap.get(file) === hash) continue;

    process.stdout.write(`  ${file} … `);
    try {
      const isConcurrent = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY/i.test(sql);
      if (isConcurrent) {
        if (countStatements(sql) !== 1) {
          throw new Error(
            "CREATE INDEX CONCURRENTLY migration must contain exactly one statement"
          );
        }
        const client = await pool.connect();
        try {
          await client.query("SET statement_timeout = 0");
          await client.query(sql);
        } finally {
          await client.query("RESET statement_timeout").catch(() => {});
          client.release();
        }
      } else {
        // Files are written idempotent by convention; multi-statement strings
        // are fine through pg's simple query protocol.
        await pool.query(sql);
      }
      await pool.query(
        `INSERT INTO _raw_migrations (filename, hash) VALUES ($1, $2)
         ON CONFLICT (filename) DO UPDATE SET hash = EXCLUDED.hash, applied_at = now()`,
        [file, hash]
      );
      console.log(appliedMap.has(file) ? "re-applied (changed)" : "applied");
      ran++;
    } catch (e) {
      failed++;
      console.log("ERROR");
      console.error(`    ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
      // Continue: one bad statement must not block the remaining files.
    }
  }

  if (ran === 0) console.log("  all migrations up to date");
  else console.log(`  ${ran} migration file(s) applied`);
  if (failed > 0) {
    throw new Error(`${failed} migration file(s) failed`);
  }
}

main()
  .then(() => pool.end())
  .catch((e) => {
    console.error("migration runner failed:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
