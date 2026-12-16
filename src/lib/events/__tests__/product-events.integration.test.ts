import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { recordProductEvent, summarizeProductEvents } from "../product-events";

// CI không có PostgreSQL thật: dùng PGlite in-memory với đúng migration 0046,
// cùng pattern với các suite `*.postgres.test.ts`, để integration test vẫn chạy
// trong job Jest mà không cần service DB.
let mockDbInstance: unknown;

jest.mock("@/db", () => ({
  get db() {
    return mockDbInstance;
  },
}));

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  const migration = readFileSync(
    join(process.cwd(), "drizzle/migrations/0046_product_events_and_watchlist_shares.sql"),
    "utf8"
  );
  await client.exec(migration);
  mockDbInstance = drizzle(client, { schema });
});

afterAll(async () => {
  await client.close();
});

describe("product events (integration)", () => {
  beforeEach(async () => {
    await (mockDbInstance as ReturnType<typeof drizzle>).delete(schema.productEvents);
  });
  afterEach(async () => {
    await (mockDbInstance as ReturnType<typeof drizzle>).delete(schema.productEvents);
  });

  it("counts events and splits real/test logins", async () => {
    await recordProductEvent("user_login", { isTest: false, username: "cuongtv" });
    await recordProductEvent("user_login", { isTest: true, username: "accmgmt_test" });
    await recordProductEvent("watchlist_gate_view");

    const summary = await summarizeProductEvents(30);
    expect(summary.counts.user_login).toBe(2);
    expect(summary.counts.watchlist_gate_view).toBe(1);
    expect(summary.realUserLogins).toBe(1);
    expect(summary.testUserLogins).toBe(1);
  });
});
