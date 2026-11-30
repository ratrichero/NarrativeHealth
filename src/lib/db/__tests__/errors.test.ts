import { isUniqueViolation } from "../errors";

describe("isUniqueViolation", () => {
  it("nhận lỗi 23505 ở tầng ngoài", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
  });

  it("nhận 23505 bị Drizzle bọc trong cause", () => {
    const wrapped = new Error("Failed query: insert ...");
    (wrapped as Error & { cause?: unknown }).cause = Object.assign(
      new Error("duplicate key value violates unique constraint"),
      { code: "23505" }
    );
    expect(isUniqueViolation(wrapped)).toBe(true);
  });

  it("không nhầm lỗi khác thành trùng khoá", () => {
    const error = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    expect(isUniqueViolation(error)).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation("23505")).toBe(false);
  });
});
