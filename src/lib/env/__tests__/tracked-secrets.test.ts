// ENV-TRACKED: test cho scripts/check-tracked-secrets.js — gate phải chặn mọi
// biến thể .env thật và cho qua template.
const { isForbiddenPath, findForbidden } = require("../../../../scripts/check-tracked-secrets.js") as {
  isForbiddenPath: (file: string) => boolean;
  findForbidden: (files: string[]) => string[];
};

describe("check-tracked-secrets", () => {
  it.each([
    ".env",
    "backend/.env",
    "backend/api/.env",
    ".env.local",
    ".env.production",
    ".env.production.local",
    ".env.staging",
    "services\\worker\\.env",
  ])("chặn %s", (file) => {
    expect(isForbiddenPath(file)).toBe(true);
  });

  it.each([
    ".env.example",
    "backend/.env.example",
    ".env.sample",
    ".env.template",
    "src/lib/env.ts",
    "docs/env.md",
    "src/lib/env/readme.txt",
  ])("cho qua %s", (file) => {
    expect(isForbiddenPath(file)).toBe(false);
  });

  it("findForbidden chỉ trả về file env thật", () => {
    expect(
      findForbidden([".env.example", ".env", "src/app/page.tsx", "api/.env.local"])
    ).toEqual([".env", "api/.env.local"]);
  });
});
