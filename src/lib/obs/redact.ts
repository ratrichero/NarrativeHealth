// LOG-REDACT-01: log helpers that never print credentials.
//
// Errors from fetch/DB/pg rarely contain a raw secret, but the paths that log
// them also log request bodies and provider configs (LLM keys, webhook URLs
// with tokens, cookies). These helpers mask secret-looking keys and inline
// credentials before anything reaches stdout, so a 500 in production cannot
// leak `sk-...`, `Bearer ...` or a session token into pm2/journald logs.

const SECRET_KEY_RE =
  /(token|secret|password|passwd|api[-_]?key|apikey|authorization|cookie|session|private[-_]?key)/i;

const INLINE_PATTERNS: Array<[RegExp, string]> = [
  // Common provider key shapes.
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-***"],
  [/\bgsk_[A-Za-z0-9_-]{8,}/g, "gsk_***"],
  [/\bxox[bpas]-[A-Za-z0-9-]{8,}/g, "xox*-***"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "AIza***"],
  // `Authorization: Bearer <token>` / bare `Bearer <token>`.
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***"],
  // `?token=...`, `?api_key=...`, `password=...` in URLs / query strings.
  [
    /([?&](?:token|api[-_]?key|apikey|secret|password|passwd)=)[^&\s"']+/gi,
    "$1***",
  ],
];

export function redactString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of INLINE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Deep-mask secret-looking object keys and inline credentials. */
export function redact(input: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (typeof input === "string") return redactString(input);
  if (Array.isArray(input)) return input.map((item) => redact(item, depth + 1));
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      out[key] = SECRET_KEY_RE.test(key) ? "***" : redact(value, depth + 1);
    }
    return out;
  }
  return input;
}

/** Safe message for an unknown thrown value. */
export function redactError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    const tail = cause === undefined ? "" : ` (cause: ${redactString(String(cause))})`;
    return redactString(`${error.name}: ${error.message}`) + tail;
  }
  return redactString(String(error));
}

/**
 * Log an error with an optional structured context. Context is deep-redacted;
 * the error message is pattern-redacted. Returns the string it logged so tests
 * and callers can assert on it.
 */
export function logError(scope: string, error: unknown, context?: unknown): string {
  const suffix = context === undefined ? "" : ` ${JSON.stringify(redact(context))}`;
  const line = `[${scope}] ${redactError(error)}${suffix}`;
  console.error(line);
  return line;
}
