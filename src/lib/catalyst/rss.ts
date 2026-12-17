// RADAR-06 — nguồn news qua RSS (free, đã probe 200 ngày 2026-11-18):
//   CoinDesk (308 → 200 với redirect), Cointelegraph, Decrypt, The Block.
// Chỉ lưu tiêu đề + link + thời gian; không lưu toàn văn bài báo.

import { readResponseTextCapped, safeFetch } from "@/lib/net/safe-fetch";
import { extractTickers } from "./normalize";
import type { CatalystFact, CatalystSource } from "./types";

export const RSS_FEEDS: Array<{ source: CatalystSource; url: string; label: string }> = [
  { source: "RSS_COINDESK", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", label: "CoinDesk" },
  { source: "RSS_COINTELEGRAPH", url: "https://cointelegraph.com/rss", label: "Cointelegraph" },
  { source: "RSS_DECRYPT", url: "https://decrypt.co/feed", label: "Decrypt" },
  { source: "RSS_THEBLOCK", url: "https://www.theblock.co/rss.xml", label: "The Block" },
];

const UA = "Mozilla/5.0 (compatible; NarrativeHealth/1.0; +https://coins.run.place)";
const CACHE_MS = 10 * 60_000;
const MAX_ITEMS = 30;
/** Feed RSS thật ~50–500 KB; 2 MB là trần an toàn cho cả feed nhiều item. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const cache = new Map<string, { expires: number; facts: CatalystFact[] }>();
// Khi nguồn trả 429/Retry-After, tạm ngừng gọi nguồn đó đến hết thời hạn
// để không spam request và không lặp log lỗi mỗi lượt sync.
const rateLimitHolds = new Map<string, { until: number; message: string }>();
const DEFAULT_RETRY_AFTER_MS = 5 * 60_000;

/** Parse Retry-After (giây hoặc HTTP date) thành số mili-giây; 0 nếu không hợp lệ. */
export function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
  const timestamp = Date.parse(trimmed);
  return Number.isFinite(timestamp) && timestamp > now ? timestamp - now : 0;
}

// Một entity hỏng (`&#99999999;` > U+10FFFF) làm `String.fromCodePoint` ném
// RangeError; lỗi đó thoát ra khỏi parseRssItems và biến cả feed thành lỗi vĩnh
// viễn. Giữ nguyên entity ngoài miền thay vì làm sập nguồn tin.
function codePoint(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return "\ufffd";
  return String.fromCodePoint(value);
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code) => codePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => codePoint(parseInt(code, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "")).trim();
}

function pick(block: string, tag: string): string | null {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? stripTags(match[1]) : null;
}

/** Pure: parse XML RSS thành facts. Test dùng fixture thật. */
export function parseRssItems(xml: string, source: CatalystSource): CatalystFact[] {
  const facts: CatalystFact[] = [];
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];

  for (const item of items.slice(0, MAX_ITEMS)) {
    const title = pick(item, "title");
    const link = pick(item, "link");
    if (!title || !link) continue;

    const guid = pick(item, "guid");
    const pubDate = pick(item, "pubDate");
    const published = pubDate ? new Date(pubDate) : new Date();
    const symbols = extractTickers(title);

    facts.push({
      type: "NEWS",
      source,
      externalId: `${source.toLowerCase()}:${guid || link}`.slice(0, 200),
      title: title.slice(0, 300),
      sourceUrl: link,
      symbols,
      publishedAt: (Number.isFinite(published.getTime()) ? published : new Date()).toISOString(),
      eventDate: null,
      facts: { feed: source },
      raw: { title, link, pubDate },
    });
  }

  return facts;
}

export async function fetchRssFeed(feed: {
  source: CatalystSource;
  url: string;
}): Promise<CatalystFact[]> {
  const now = Date.now();
  const cached = cache.get(feed.source);
  if (cached && cached.expires > now) return cached.facts;

  const hold = rateLimitHolds.get(feed.source);
  if (hold) {
    if (hold.until > now) throw new Error(hold.message);
    rateLimitHolds.delete(feed.source);
  }

  // SSRF-GUARD + body cap: nội dung feed do bên thứ ba kiểm soát, và một feed
  // có thể trả 302 sang `http://169.254.169.254/` hoặc một body vài trăm MB.
  // `redirect: "follow"` cũ bỏ qua mọi kiểm tra vì fetch tự đi theo Location.
  const response = await safeFetch(feed.url, {
    headers: { accept: "application/rss+xml, application/xml;q=0.9, */*;q=0.8", "user-agent": UA },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!response.ok) {
    const message = `RSS ${feed.source} HTTP ${response.status}`;
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    if (response.status === 429 || retryAfterMs > 0) {
      rateLimitHolds.set(feed.source, {
        until: Date.now() + (retryAfterMs > 0 ? retryAfterMs : DEFAULT_RETRY_AFTER_MS),
        message,
      });
    }
    throw new Error(message);
  }
  const xml = await readResponseTextCapped(response, MAX_BODY_BYTES);
  const facts = parseRssItems(xml, feed.source);
  if (facts.length === 0) {
    throw new Error(`RSS ${feed.source}: không parse được item nào`);
  }
  rateLimitHolds.delete(feed.source);
  cache.set(feed.source, { expires: Date.now() + CACHE_MS, facts });
  return facts;
}

export function _resetRssCache(): void {
  cache.clear();
  rateLimitHolds.clear();
}
