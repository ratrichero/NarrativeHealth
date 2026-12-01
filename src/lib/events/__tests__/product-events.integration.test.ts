import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { db } from "@/db";
import { productEvents } from "@/db/schema";
import { recordProductEvent, summarizeProductEvents } from "../product-events";

describe("product events (integration)", () => {
  beforeEach(async () => {
    await db.delete(productEvents);
  });
  afterEach(async () => {
    await db.delete(productEvents);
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
