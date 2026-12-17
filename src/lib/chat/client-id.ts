// CHAT-ID — signed anonymous client id for chat rate limit / daily quota.
//
// When no trusted client IP is available (TRUST_PROXY unset), the client
// supplies sessionId/fingerprint itself, so keying the budget on those lets
// anyone reset the budget by sending a new value. This cookie is an
// HMAC-signed random id: the server issues it, the client cannot forge a
// value for someone else, and it survives requests/restarts.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const CHAT_ID_COOKIE = "nh_chat_id";
const MAX_AGE_SEC = 30 * 24 * 60 * 60;

function secret(): string {
  // AUTH_SECRET is required in production; the process-local fallback keeps
  // dev/test working when it is unset.
  return process.env.AUTH_SECRET || "narrativehealth-chat-id-dev-secret";
}

function signature(id: string): string {
  return createHmac("sha256", secret()).update(`chat-id:${id}`).digest("base64url");
}

export function signChatId(id: string): string {
  return `${id}.${signature(id)}`;
}

export function verifyChatId(value: string | undefined | null): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const got = value.slice(dot + 1);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return null;
  const expected = signature(id);
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

export interface ChatClientId {
  id: string;
  /** Set-Cookie value when this request had no valid cookie yet. */
  setCookie: string | null;
}

export function resolveChatClientId(
  cookieValue: string | undefined | null,
  secure: boolean
): ChatClientId {
  const existing = verifyChatId(cookieValue);
  if (existing) return { id: existing, setCookie: null };
  const id = randomUUID();
  const parts = [
    `${CHAT_ID_COOKIE}=${signChatId(id)}`,
    "Path=/",
    `Max-Age=${MAX_AGE_SEC}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return { id, setCookie: parts.join("; ") };
}
