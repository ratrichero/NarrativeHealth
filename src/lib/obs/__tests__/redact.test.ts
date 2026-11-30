import { redact, redactError, redactString, logError } from "../redact";

describe("log redaction", () => {
  it("mask inline provider keys", () => {
    const text = "call failed key=sk-abc123456789 gsk_abcdefgh12345678 AIzaSyA1234567890abcdefghijklmnop";
    const out = redactString(text);
    expect(out).not.toContain("sk-abc123456789");
    expect(out).not.toContain("gsk_abcdefgh12345678");
    expect(out).not.toContain("AIzaSyA1234567890abcdefghijklmnop");
    expect(out).toContain("sk-***");
    expect(out).toContain("gsk_***");
  });

  it("mask bearer tokens and secret query params", () => {
    const out = redactString(
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig https://x.test/hook?token=ab12cd34ef56&a=1&api_key=zzz999"
    );
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).not.toContain("ab12cd34ef56");
    expect(out).not.toContain("zzz999");
    expect(out).toContain("token=***");
    expect(out).toContain("api_key=***");
  });

  it("mask secret-looking object keys recursively", () => {
    const out = redact({
      provider: { baseUrl: "https://api.test/v1", apiKey: "sk-live-1234567890" },
      headers: { Authorization: "Bearer abcdefghijkl" },
      nested: [{ password: "hunter2", keep: "visible" }],
    }) as Record<string, unknown>;

    expect(JSON.stringify(out)).not.toContain("sk-live-1234567890");
    expect(JSON.stringify(out)).not.toContain("hunter2");
    expect(JSON.stringify(out)).not.toContain("abcdefghijkl");
    expect(JSON.stringify(out)).toContain("visible");
    expect(JSON.stringify(out)).toContain("https://api.test/v1");
  });

  it("redacts secrets embedded in error messages", () => {
    const error = new Error("POST https://api.test/v1?token=supersecret123 failed with sk-abcdef123456");
    const message = redactError(error);
    expect(message).not.toContain("supersecret123");
    expect(message).not.toContain("sk-abcdef123456");
    expect(message).toContain("Error:");
  });

  it("logError never writes the secret to the console", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const line = logError("POST /api/auth/login", new Error("bad key sk-secret1234567890"), {
        apiKey: "sk-another-secret-000",
      });
      const written = spy.mock.calls.flat().join(" ");
      expect(written).not.toContain("sk-secret1234567890");
      expect(written).not.toContain("sk-another-secret-000");
      expect(line).toContain("[POST /api/auth/login]");
    } finally {
      spy.mockRestore();
    }
  });
});
