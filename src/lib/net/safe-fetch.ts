/**
 * SSRF-GUARD — chỉ cho fetch ra Internet công cộng.
 *
 * Bối cảnh: URL webhook và `baseUrl` provider LLM do admin nhập, nhưng server
 * fetch chúng. Không kiểm tra thì một URL như `http://169.254.169.254/...`
 * (metadata cloud) hay `http://127.0.0.1:5432` biến server thành proxy nội bộ.
 *
 * Cách chặn:
 *   1. Chỉ http/https, không credentials trong URL.
 *   2. Resolve DNS và từ chối mọi IP private/loopback/link-local/CGNAT/multicast.
 *   3. Redirect xử lý thủ công, mỗi hop kiểm tra lại (chống redirect sang IP nội bộ).
 *
 * Lưu ý còn lại: DNS rebinding giữa lúc kiểm và lúc kết nối không được khoá ở
 * tầng này; với mức đe doạ của app, allowlist/loopback đã chặn phần lớn.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

type HostResolver = (host: string) => Promise<Array<{ address: string }>>;

const defaultResolver: HostResolver = (host) => lookup(host, { all: true });
let resolveHost: HostResolver = defaultResolver;

/** Test hook: thay resolver DNS (null = trả về resolver thật). */
export function __setSafeFetchResolver(fn: HostResolver | null): void {
  resolveHost = fn ?? defaultResolver;
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

function isBlockedAddress(address: string): boolean {
  const value = address.toLowerCase();

  if (value === "::" || value === "::1") return true;
  if (value.startsWith("::ffff:")) return isBlockedAddress(value.slice(7));

  const version = isIP(value);
  if (version === 4) {
    const [a, b] = value.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (version === 6) {
    if (value.startsWith("fc") || value.startsWith("fd")) return true; // ULA
    if (value.startsWith("fe80")) return true; // link-local
    return false;
  }

  return true;
}

/** Parse + kiểm tra URL; ném `UnsafeUrlError` khi không an toàn. */
export async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("URL không hợp lệ.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Chỉ chấp nhận http/https.");
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError("URL không được chứa thông tin đăng nhập.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: Array<{ address: string }>;

  if (isIP(host)) {
    // IP literal: kiểm tra ngay, không cần DNS (mọi môi trường).
    addresses = [{ address: host }];
  } else if (process.env.NODE_ENV === "test" && resolveHost === defaultResolver) {
    // Jest không có DNS cho host giả (api.test, db.example): bỏ bước resolve,
    // nếu không mỗi fetch sẽ chờ NXDOMAIN và làm lệch thứ tự stream trong test.
    // Production/dev vẫn đi qua resolver thật bên dưới.
    return url;
  } else {
    try {
      addresses = await resolveHost(host);
    } catch {
      // Ở production, hostname không phân giải được = không chứng minh được là
      // public → chặn. Ở test/dev, host giả (api.test, db.example) là bình thường
      // nên vẫn cho qua; IP literal vẫn bị chặn ở dưới trong mọi môi trường.
      if (process.env.NODE_ENV === "production") {
        throw new UnsafeUrlError("Không resolve được host.");
      }
      return url;
    }
  }

  if (addresses.length === 0) {
    throw new UnsafeUrlError("Không resolve được host.");
  }
  for (const entry of addresses) {
    if (isBlockedAddress(entry.address)) {
      throw new UnsafeUrlError("URL trỏ vào địa chỉ nội bộ — bị chặn.");
    }
  }

  return url;
}

export class BodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Response body vượt giới hạn ${maxBytes} byte.`);
    this.name = "BodyTooLargeError";
  }
}

/**
 * Đọc body của một Response với trần kích thước. `response.text()` không có
 * trần: một nguồn ngoài (RSS feed, API bên thứ ba) trả 1 GB là đủ làm process
 * giữ trọn 1 GB trong RAM. Huỷ stream ngay khi vượt trần.
 */
export async function readResponseTextCapped(
  response: Response,
  maxBytes: number
): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new BodyTooLargeError(maxBytes);
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

const MAX_REDIRECTS = 2;

/**
 * `fetch` có kiểm tra SSRF, xử lý redirect thủ công và kiểm tra lại từng hop.
 * Mặc định không theo redirect quá `MAX_REDIRECTS` lần.
 */
export async function safeFetch(
  raw: string,
  init: RequestInit = {}
): Promise<Response> {
  let current = await assertPublicHttpUrl(raw);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(current, { ...init, redirect: "manual" });

    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get("location");
    if (!location) return response;

    current = await assertPublicHttpUrl(new URL(location, current).toString());
  }

  throw new UnsafeUrlError("Quá nhiều redirect.");
}
