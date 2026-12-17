import { defineConfig } from "drizzle-kit";

const databaseUrl =
  process.env.DATABASE_URL?.replace("postgresql+asyncpg://", "postgresql://") ||
  "postgresql://postgres:postgres@localhost:5432/narrative_health";

// MIGRATION-SINGLE-PATH: đường áp dụng migration duy nhất là raw-SQL runner
// `npm run db:migrate` (scripts/migrate-raw.ts) trên drizzle/migrations/*.sql.
// `drizzle-kit generate` không còn dùng (không có nợ journal); nếu chạy tay,
// đặt out vào drizzle/migrations để file mới không rơi ra ngoài thư mục deploy đọc.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle/migrations",
  dbCredentials: {
    url: databaseUrl,
  },
});
