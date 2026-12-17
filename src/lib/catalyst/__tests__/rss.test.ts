import {
  _resetRssCache,
  fetchRssFeed,
  parseRetryAfterMs,
  parseRssItems,
} from "@/lib/catalyst/rss";
import { readResponseTextCapped, safeFetch } from "@/lib/net/safe-fetch";

jest.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: jest.fn(),
  readResponseTextCapped: jest.fn(),
}));

const safeFetchMock = safeFetch as jest.Mock;
const readResponseMock = readResponseTextCapped as jest.Mock;

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title><![CDATA[Bitcoin ETF inflows hit $1.2B as $BTC rallies]]></title>
    <link>https://example.com/a</link>
    <guid isPermaLink="false">guid-1</guid>
    <pubDate>Wed, 18 Nov 2026 03:00:00 GMT</pubDate>
  </item>
  <item>
    <title>Solana &amp; $SOL upgrade ships</title>
    <link>https://example.com/b?utm=1&amp;x=2</link>
    <pubDate>Tue, 17 Nov 2026 22:30:00 GMT</pubDate>
  </item>
  <item>
    <link>https://example.com/no-title</link>
  </item>
</channel></rss>`;

describe("parseRssItems", () => {
  it("parse item, giữ link gốc và bỏ HTML/CDATA", () => {
    const facts = parseRssItems(xml, "RSS_COINDESK");
    expect(facts).toHaveLength(2);

    expect(facts[0].title).toBe("Bitcoin ETF inflows hit $1.2B as $BTC rallies");
    expect(facts[0].sourceUrl).toBe("https://example.com/a");
    expect(facts[0].externalId).toBe("rss_coindesk:guid-1");
    expect(facts[0].type).toBe("NEWS");
    expect(facts[0].symbols).toContain("BTC");
    expect(facts[0].publishedAt).toBe("2026-11-18T03:00:00.000Z");

    expect(facts[1].title).toBe("Solana & $SOL upgrade ships");
    expect(facts[1].sourceUrl).toBe("https://example.com/b?utm=1&x=2");
    expect(facts[1].symbols).toContain("SOL");
  });

  it("bỏ item thiếu title/link và xml rỗng trả mảng rỗng", () => {
    expect(parseRssItems("<rss></rss>", "RSS_DECRYPT")).toEqual([]);
  });
});

describe("fetchRssFeed — Retry-After và cooldown", () => {
  const feed = { source: "RSS_COINDESK" as const, url: "https://example.com/rss" };

  function mockResponse(status: number, headers: Record<string, string> = {}): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(headers),
    } as Response;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    _resetRssCache();
    jest.useRealTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    _resetRssCache();
  });

  it("parse Retry-After dạng giây và HTTP date", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(parseRetryAfterMs("120", now)).toBe(120_000);
    expect(parseRetryAfterMs("Tue, 01 Dec 2026 00:05:00 GMT", now)).toBe(300_000);
    expect(parseRetryAfterMs("bad", now)).toBe(0);
    expect(parseRetryAfterMs(null, now)).toBe(0);
  });

  it("429 có Retry-After: không gọi lại nguồn cho đến khi hết hạn", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    safeFetchMock.mockResolvedValue(mockResponse(429, { "retry-after": "120" }));

    await expect(fetchRssFeed(feed)).rejects.toThrow("RSS RSS_COINDESK HTTP 429");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);

    await expect(fetchRssFeed(feed)).rejects.toThrow("RSS RSS_COINDESK HTTP 429");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date("2026-12-01T00:02:01Z"));
    safeFetchMock.mockResolvedValue(mockResponse(200));
    readResponseMock.mockResolvedValue(xml);
    await expect(fetchRssFeed(feed)).resolves.toHaveLength(2);
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });
});
