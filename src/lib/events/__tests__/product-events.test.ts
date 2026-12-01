import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@/db", () => ({ db: {} }));

import { isTestAccount } from "../product-events";

describe("isTestAccount", () => {
  it("flags smoke/test/probe/e2e accounts in common separators", () => {
    for (const username of ["accmgmt_test", "authflow_probe", "smoke-test", "e2e.admin", "load_test"]) {
      expect(isTestAccount(username)).toBe(true);
    }
  });

  it("counts a normal username as a real account", () => {
    for (const username of ["cuongtv", "alice", "testament", "contest"]) {
      expect(isTestAccount(username)).toBe(false);
    }
    expect(isTestAccount(null)).toBe(false);
  });
});
