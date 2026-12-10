import { describe, expect, it } from "@jest/globals";
import {
  normalizeRequestId,
  requestIdFromHeaders,
  REQUEST_ID_HEADER,
  REQUEST_ID_MAX_LENGTH,
} from "../request-id";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function headersWith(value: string | null): { get(name: string): string | null } {
  return { get: (name: string) => (name === REQUEST_ID_HEADER ? value : null) };
}

describe("normalizeRequestId", () => {
  it("keeps an id that is already safe", () => {
    expect(normalizeRequestId("req_2026-12-03:abc.1")).toBe("req_2026-12-03:abc.1");
    expect(normalizeRequestId("  abc123  ")).toBe("abc123");
  });

  it("rejects values that could inject content into a log line", () => {
    expect(normalizeRequestId("abc 123")).toBeNull();
    expect(normalizeRequestId("abc\n123")).toBeNull();
    expect(normalizeRequestId('abc"123')).toBeNull();
    expect(normalizeRequestId("abc$()123")).toBeNull();
  });

  it("rejects empty and over-long values", () => {
    expect(normalizeRequestId("")).toBeNull();
    expect(normalizeRequestId("   ")).toBeNull();
    expect(normalizeRequestId(undefined)).toBeNull();
    expect(normalizeRequestId(null)).toBeNull();
    expect(normalizeRequestId("a".repeat(REQUEST_ID_MAX_LENGTH + 1))).toBeNull();
    expect(normalizeRequestId("a".repeat(REQUEST_ID_MAX_LENGTH))).toHaveLength(REQUEST_ID_MAX_LENGTH);
  });
});

describe("requestIdFromHeaders", () => {
  it("uses the incoming x-request-id so middleware and route share one id", () => {
    expect(requestIdFromHeaders(headersWith("proxy-request-1"))).toBe("proxy-request-1");
  });

  it("generates a UUID when the header is missing or unsafe", () => {
    expect(requestIdFromHeaders(headersWith(null))).toMatch(UUID_RE);
    expect(requestIdFromHeaders(headersWith("bad id\n"))).toMatch(UUID_RE);
  });

  it("generates a different id per call when the header is absent", () => {
    expect(requestIdFromHeaders(headersWith(null))).not.toBe(requestIdFromHeaders(headersWith(null)));
  });
});
