/**
 * ALERT-06 — Token unlock collector (provider-driven, optional).
 *
 * Ghi nhận lịch mở khóa token vào event_risks để Decision Engine trừ điểm
 * rủi ro tự động. Nguồn dữ liệu qua biến môi trường UNLOCK_DATA_URL:
 *   • Không cấu hình → collector là no-op (không lỗi).
 *   • Cấu hình     → GET UNLOCK_DATA_URL, kỳ vọng JSON mảng các phần tử:
 *
 *       {
 *         "symbol":    "ARB",          // khớp coins.symbol (không phân biệt hoa/thường)
 *         "title":     "ARB cliff unlock",
 *         "eventDate": "2026-10-15",
 *         "riskLevel": "HIGH",          // CRITICAL|HIGH|MEDIUM|LOW (mặc định theo % supply)
 *         "riskScore": 70,              // tùy chọn — nếu thiếu, suy từ riskLevel
 *         "description": "...",          // tùy chọn
 *         "sourceUrl":  "...",           // tùy chọn
 *         "expiresAt":  "2026-10-20"     // tùy chọn — hết hạn sau ngày event
 *       }
 *
 * Các provider khả dụng, chạy theo thứ tự ưu tiên:
 *   1. DefiLlama emissions (miễn phí, không cần key) → đọc
 *      https://defillama-datasets.llama.fi/emissions/{slug}. Tắt bằng
 *      UNLOCK_DEFILLAMA_ENABLED=false. Chỉ fallback sang provider sau khi
 *      không dự án nào của coin được DefiLlama phủ (slug 404).
 *      UNLOCK_DEFILLAMA_SLUGS="CAKE=pancakeswap,THE=thena" để ghi đè slug;
 *      có sẵn alias TON=ton, LISTA=lista-dao.
 *   1b. Bù coin DefiLlama chưa phủ: PatternPlus (miễn phí, CC BY 4.0, phải
 *      ghi "Data: PatternPlus"; tắt bằng UNLOCK_PATTERNPLUS_ENABLED=false) và
 *      rule escrow XRP (ngày 1 hằng tháng, 1B XRP, nguồn on-chain).
 *   2. Apify provider → chạy Apify actor foxlabs/token-unlocks-calendar
 *      (cùng dữ liệu DefiLlama, ~326 dự án). Chỉ dùng khi có APIFY_TOKEN
 *      và DefiLlama chưa phủ được coin nào.
 *      APIFY_UNLOCK_DAYS_AHEAD giới hạn cửa sổ nhìn trước (mặc định 45),
 *      dùng chung cho cả DefiLlama.
 *   3. UNLOCK_DATA_URL → endpoint JSON tự host / thủ công (mảng entries).
 *
 * Bỏ qua khoản chỉ là incentives/farming (không phải unlock thật). Slug 404
 * là "chưa được phủ", không phải lỗi — không đưa vào errors để tránh STALE giả.
 *
 * Upsert an toàn: event trùng (coin + eventDate + eventType='TOKEN_UNLOCK')
 * được cập nhật thay vì nhân đôi. Nếu symbol chưa có trong coins → bỏ qua và
 * báo trong summary. Cả hai provider đều không cấu hình → no-op (không lỗi).
 */

import { db } from "@/db";
import { eventRisks, coins } from "@/db/schema";
import { eq, and, sql, inArray, notInArray, like, or } from "drizzle-orm";
import { recordUnlockSyncState } from "@/lib/catalyst/unlock-sync-state";

export interface UnlockSyncSummary {
  configured: boolean;
  fetched: number;
  matched: number;
  upserted: number;
  skipped: { symbol: string; reason: string }[];
  errors: string[];
}

const RISK_LEVEL_SCORE: Record<string, number> = {
  CRITICAL: 90,
  HIGH: 70,
  MEDIUM: 50,
  LOW: 25,
};

interface UnlockEntry {
  symbol?: string;
  title?: string;
  eventDate?: string;
  riskLevel?: string;
  riskScore?: number | string;
  description?: string;
  sourceUrl?: string;
  expiresAt?: string;
}

// ─── Provider 1: Apify foxlabs/token-unlocks-calendar (UNLOCK-01) ────────

interface ApifyUnlockItem {
  token?: string;
  project?: string;
  unlockDateIso?: string;
  unlockType?: string;
  category?: string;
  tokensUnlocked?: number | string;
  pctOfMaxSupply?: number | string;
  description?: string;
}

function riskFromPct(pct: number | null): { level: string; score: number } {
  if (pct === null) return { level: "MEDIUM", score: 50 };
  if (pct >= 5) return { level: "CRITICAL", score: 90 };
  if (pct >= 2) return { level: "HIGH", score: 70 };
  if (pct >= 1) return { level: "MEDIUM", score: 50 };
  return { level: "LOW", score: 25 };
}

async function fetchApifyUnlocks(errors: string[]): Promise<UnlockEntry[] | null> {
  // Đọc thẳng tên env (trước đây ghép chuỗi `"APIFY" + "_TOKEN"`), để
  // `git grep APIFY_TOKEN` thấy được consumer — audit env đã bỏ sót đúng vì thế.
  const token = process.env.APIFY_TOKEN?.trim();
  if (!token) return null;

  const daysAhead = Number(process.env.APIFY_UNLOCK_DAYS_AHEAD ?? 45) || 45;
  const base = "https://api.apify.com/v2";

  try {
    // 1. Kick off the actor run (sync HTTP API — no client dependency).
    const runRes = await fetch(
      `${base}/acts/foxlabs~token-unlocks-calendar/runs?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ daysAhead, maxResults: 1000 }),
        signal: AbortSignal.timeout(20000),
      }
    );
    if (!runRes.ok) {
      errors.push(`Apify run start HTTP ${runRes.status}`);
      return null;
    }
    const runBody = (await runRes.json()) as { data?: { id?: string } };
    const runId = runBody.data?.id;
    if (!runId) {
      errors.push("Apify run start: missing run id");
      return null;
    }

    // 2. Poll the run until it finishes (actor reads the source live —
    //    typically 10-60s for this dataset size).
    let status = "READY";
    let datasetId: string | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const pollRes = await fetch(
        `${base}/actor-runs/${runId}?token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(15000) }
      );
      if (!pollRes.ok) continue;
      const poll = (await pollRes.json()) as {
        data?: { status?: string; defaultDatasetId?: string };
      };
      status = poll.data?.status ?? "UNKNOWN";
      datasetId = poll.data?.defaultDatasetId ?? datasetId;
      if (status === "SUCCEEDED" || status === "FAILED" || status === "ABORTED") break;
    }
    if (status !== "SUCCEEDED" || !datasetId) {
      errors.push(`Apify run ${runId} ended ${status}`);
      return null;
    }

    // 3. Read the dataset items and map to the generic UnlockEntry shape.
    const itemsRes = await fetch(
      `${base}/datasets/${datasetId}/items?token=${encodeURIComponent(token)}`,
      { signal: AbortSignal.timeout(30000) }
    );
    if (!itemsRes.ok) {
      errors.push(`Apify dataset HTTP ${itemsRes.status}`);
      return null;
    }
    const items = (await itemsRes.json()) as ApifyUnlockItem[];

    return items
      .filter(
        (it) => typeof it.token === "string" && typeof it.unlockDateIso === "string"
      )
      .map((it) => {
        const eventDate = it.unlockDateIso!.slice(0, 10);
        const pct = it.pctOfMaxSupply != null ? Number(it.pctOfMaxSupply) : null;
        const risk = riskFromPct(Number.isFinite(pct) ? pct : null);
        const tokenNum =
          it.tokensUnlocked != null ? Number(it.tokensUnlocked) : null;
        const description =
          it.description?.trim() ||
          `${Number.isFinite(tokenNum) ? tokenNum!.toLocaleString("en-US") : "?"} tokens (${Number.isFinite(pct) ? pct!.toFixed(2) : "?"}% of max supply) → ${it.category ?? "unspecified"}`;
        return {
          symbol: it.token!.toUpperCase(),
          title: `${it.token!.toUpperCase()} ${it.unlockType ?? "unlock"} unlock`.slice(0, 200),
          eventDate,
          riskLevel: risk.level,
          riskScore: risk.score,
          description,
          sourceUrl: "https://defillama.com/unlocks",
          expiresAt: new Date(
            new Date(eventDate + "T00:00:00Z").getTime() + 86400000
          )
            .toISOString()
            .slice(0, 10),
        } satisfies UnlockEntry;
      });
  } catch (error) {
    errors.push(
      `Apify fetch failed: ${error instanceof Error ? error.message : "Unknown"}`
    );
    return null;
  }
}

// ─── Provider 0: DefiLlama emissions datasets (miễn phí) ───────────────

interface DefiLlamaProtocol {
  symbol?: string | null;
  slug?: string;
  name?: string;
  gecko_id?: string | null;
}

interface DefiLlamaAllocation {
  recipient?: string;
  category?: string;
  unlockType?: string;
  amount?: number | string;
}

interface DefiLlamaUnlockEvent {
  timestamp?: number;
  cliffAllocations?: DefiLlamaAllocation[];
  linearAllocations?: DefiLlamaAllocation[];
}

interface DefiLlamaSupplyMetrics {
  maxSupply?: number;
}

export interface DefiLlamaDataset {
  name?: string;
  gecko_id?: string | null;
  supplyMetrics?: DefiLlamaSupplyMetrics | null;
  metadata?: {
    incentivesOnly?: boolean;
    supplyMetrics?: DefiLlamaSupplyMetrics | null;
    unlockEvents?: DefiLlamaUnlockEvent[];
  };
}

const DEFILLAMA_PROTOCOLS_URL = "https://api.llama.fi/protocols";
const DEFILLAMA_DATASET_BASE = "https://defillama-datasets.llama.fi/emissions/";
const DEFILLAMA_MAX_DATASET_FETCHES = 120;
const DEFILLAMA_CONCURRENCY = 4;
const DEFILLAMA_UA = "NarrativeHealth/1.0 (+unlock-collector)";
const PATTERNPLUS_UNLOCKS_URL = "https://pattern.plus/api/v1/unlocks.json";
const XRP_MAX_SUPPLY = 100_000_000_000;
const XRP_ESCROW_MONTHLY = 1_000_000_000;

// Alias slug đã xác minh (dataset 200, gecko_id khớp coin) nhưng không tự suy
// ra được từ symbol/tên/coingeckoId. Env UNLOCK_DEFILLAMA_SLUGS vẫn ưu tiên hơn.
const DEFILLAMA_BUILTIN_SLUGS: Record<string, string> = {
  TON: "ton",
  LISTA: "lista-dao",
};

function slugifyName(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const SLUG_SUFFIX_RE =
  /-(v\d+|amm|infinity|stableswap|options|perps|lending|dex|cdp|bridge|staking|liquid-staking|launchpool-staking|farms?|pools?|swap|earn|vaults?)$/;

function stripSlugSuffixes(slug: string): string {
  let out = slug;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(SLUG_SUFFIX_RE, "");
    if (next === out || !next) break;
    out = next;
  }
  return out;
}

function parseSlugOverrides(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (raw ?? "").split(",")) {
    const [sym, slug] = part.split("=").map((s) => s.trim());
    if (!sym || !slug) continue;
    out[sym.toUpperCase()] = slug.toLowerCase();
  }
  return out;
}

/** Sinh danh sách slug emissions ứng viên cho một coin (không gọi mạng). */
export function defillamaSlugCandidates(
  symbol: string,
  name: string,
  coingeckoId: string | null | undefined,
  protocols: DefiLlamaProtocol[],
  overrides: Record<string, string>
): string[] {
  const upper = symbol.trim().toUpperCase();
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (value: string | null | undefined) => {
    if (!value) return;
    const slug = slugifyName(value);
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    out.push(slug);
  };

  if (overrides[upper]) add(overrides[upper]);
  if (DEFILLAMA_BUILTIN_SLUGS[upper]) add(DEFILLAMA_BUILTIN_SLUGS[upper]);

  const coinNameSlug = slugifyName(name);
  add(coinNameSlug);
  add(stripSlugSuffixes(coinNameSlug));
  if (coingeckoId) {
    add(coingeckoId);
    add(stripSlugSuffixes(slugifyName(coingeckoId)));
  }

  for (const protocol of protocols) {
    if ((protocol.symbol ?? "").trim().toUpperCase() !== upper) continue;
    const slug = slugifyName(protocol.slug ?? "");
    add(slug);
    add(stripSlugSuffixes(slug));
    const nameSlug = slugifyName(protocol.name ?? "");
    add(nameSlug);
    add(stripSlugSuffixes(nameSlug));
    if (protocol.gecko_id) {
      add(protocol.gecko_id);
      add(stripSlugSuffixes(slugifyName(protocol.gecko_id)));
    }
  }

  return out.slice(0, 10);
}

function isIncentiveAllocation(allocation: DefiLlamaAllocation): boolean {
  const category = (allocation.category ?? "").toLowerCase();
  const recipient = (allocation.recipient ?? "").trim();
  if (/incentive/i.test(recipient)) return true;
  // DefiLlama gắn category "farming" cho cả quỹ khóa có lịch cliff thật
  // (VD: "TON Believers Fund"). Chỉ bỏ khi tên khoản là thưởng/emission.
  if (category === "farming") {
    return (
      recipient === "" ||
      /(reward|farm|emission|mining|yield|incentive)/i.test(recipient)
    );
  }
  return false;
}

function formatTokenAmount(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Đổi một dataset DefiLlama thành các entry unlock trong cửa sổ ngày. */
export function mapDefillamaDataset(
  symbol: string,
  dataset: DefiLlamaDataset,
  now = new Date(),
  daysAhead = 45
): UnlockEntry[] {
  const upper = symbol.trim().toUpperCase();
  const meta = dataset.metadata ?? {};
  if (meta.incentivesOnly === true) return [];
  const events = Array.isArray(meta.unlockEvents) ? meta.unlockEvents : [];
  if (events.length === 0) return [];

  const maxSupplyRaw = dataset.supplyMetrics?.maxSupply ?? meta.supplyMetrics?.maxSupply;
  const maxSupply =
    typeof maxSupplyRaw === "number" && Number.isFinite(maxSupplyRaw) && maxSupplyRaw > 0
      ? maxSupplyRaw
      : null;

  const nowSec = Math.floor(now.getTime() / 1000);
  const todayStartSec = Math.floor(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000
  );
  const windowEndSec = nowSec + daysAhead * 86_400;

  interface DayBucket {
    total: number;
    types: Set<string>;
    recipients: string[];
    recipientSeen: Set<string>;
  }
  const buckets = new Map<string, DayBucket>();

  for (const event of events) {
    const ts = event.timestamp;
    if (typeof ts !== "number" || !Number.isFinite(ts)) continue;
    if (ts < todayStartSec || ts > windowEndSec) continue;
    const eventDate = new Date(ts * 1000).toISOString().slice(0, 10);

    for (const allocation of [
      ...(event.cliffAllocations ?? []),
      ...(event.linearAllocations ?? []),
    ]) {
      if (isIncentiveAllocation(allocation)) continue;
      const amount = Number(allocation.amount);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      let bucket = buckets.get(eventDate);
      if (!bucket) {
        bucket = { total: 0, types: new Set(), recipients: [], recipientSeen: new Set() };
        buckets.set(eventDate, bucket);
      }
      bucket.total += amount;
      const type = (allocation.unlockType ?? "unlock").toLowerCase();
      bucket.types.add(type);
      const recipient = (allocation.recipient ?? allocation.category ?? "unspecified").trim();
      if (recipient && !bucket.recipientSeen.has(recipient)) {
        bucket.recipientSeen.add(recipient);
        bucket.recipients.push(recipient);
      }
    }
  }

  const entries: UnlockEntry[] = [];
  const sortedBuckets = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b));
  const pctOf = (amount: number): number | null =>
    maxSupply !== null ? (amount / maxSupply) * 100 : null;

  // Unlock nhỏ rải rác hằng ngày (LOW, <1% max supply/ngày) như TIA tạo 45 dòng
  // trong 45 ngày; P4 cộng bonus theo số event active nên bị nhiễu. Khi có
  // từ 7 ngày LOW trở lên, gộp các ngày LOW theo tháng (1 dòng/tháng, ngày 1,
  // hết hạn ngày 1 tháng sau) để key ổn định giữa các lượt sync trong tháng.
  const isLowDay = ([, bucket]: [string, DayBucket]): boolean => {
    const pct = pctOf(bucket.total);
    return pct !== null && pct < 1;
  };
  const lowDays = sortedBuckets.filter(isLowDay);
  const collapseLow = lowDays.length >= 7;
  const normalBuckets = collapseLow ? sortedBuckets.filter((item) => !isLowDay(item)) : sortedBuckets;

  for (const [eventDate, bucket] of normalBuckets) {
    const pct = pctOf(bucket.total);
    const risk = riskFromPct(pct);
    const types = [...bucket.types].sort().join("/") || "token";
    const shownRecipients = bucket.recipients.slice(0, 5).join(", ");
    const more = bucket.recipients.length > 5 ? ` +${bucket.recipients.length - 5}` : "";
    const description = `${formatTokenAmount(bucket.total)} tokens${
      pct !== null ? ` (${pct.toFixed(2)}% of max supply)` : ""
    } → ${shownRecipients}${more} (DefiLlama emissions)`;

    entries.push({
      symbol: upper,
      title: `${upper} ${types} unlock`.slice(0, 200),
      eventDate,
      riskLevel: risk.level,
      riskScore: risk.score,
      description: description.slice(0, 500),
      sourceUrl: "https://defillama.com/unlocks",
      expiresAt: new Date(new Date(`${eventDate}T00:00:00Z`).getTime() + 86_400_000)
        .toISOString()
        .slice(0, 10),
    });
  }

  if (collapseLow) {
    interface MonthBucket {
      total: number;
      count: number;
      types: Set<string>;
      recipients: string[];
      recipientSeen: Set<string>;
    }
    const months = new Map<string, MonthBucket>();
    for (const [eventDate, bucket] of lowDays) {
      const monthKey = eventDate.slice(0, 7);
      let month = months.get(monthKey);
      if (!month) {
        month = { total: 0, count: 0, types: new Set(), recipients: [], recipientSeen: new Set() };
        months.set(monthKey, month);
      }
      month.total += bucket.total;
      month.count += 1;
      for (const type of bucket.types) month.types.add(type);
      for (const recipient of bucket.recipients) {
        if (month.recipientSeen.has(recipient)) continue;
        month.recipientSeen.add(recipient);
        month.recipients.push(recipient);
      }
    }

    for (const [monthKey, month] of [...months.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const [yearStr, monStr] = monthKey.split("-");
      const year = Number(yearStr);
      const mon = Number(monStr);
      const nextMonth = new Date(Date.UTC(year, mon, 1)).toISOString().slice(0, 10);
      const eventDate = `${monthKey}-01`;
      const pct = pctOf(month.total);
      const risk = riskFromPct(pct);
      const types = [...month.types].sort().join("/") || "token";
      const shownRecipients = month.recipients.slice(0, 5).join(", ");
      const more = month.recipients.length > 5 ? ` +${month.recipients.length - 5}` : "";
      const description =
        `${formatTokenAmount(month.total)} tokens${
          pct !== null ? ` (${pct.toFixed(2)}% of max supply)` : ""
        } → ${shownRecipients}${more} (DefiLlama emissions; gộp ${month.count} ngày LOW trong tháng ${monthKey})`;

      entries.push({
        symbol: upper,
        title: `${upper} recurring ${types} unlock (${monthKey})`.slice(0, 200),
        eventDate,
        riskLevel: risk.level,
        riskScore: risk.score,
        description: description.slice(0, 500),
        sourceUrl: "https://defillama.com/unlocks",
        expiresAt: nextMonth,
      });
    }
  }

  return entries;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function pushProviderError(errors: string[], message: string) {
  if (errors.length < 10) errors.push(message);
}

interface DefillamaResult {
  ok: boolean;
  covered: number;
  coveredSymbols: Set<string>;
  entries: UnlockEntry[];
}

async function fetchDefillamaUnlocks(errors: string[]): Promise<DefillamaResult> {
  try {
    const tracked = await db
      .select({ symbol: coins.symbol, name: coins.name, coingeckoId: coins.coingeckoId })
      .from(coins);
    if (tracked.length === 0) {
      return { ok: true, covered: 0, coveredSymbols: new Set(), entries: [] };
    }

    const protocolsRes = await fetch(DEFILLAMA_PROTOCOLS_URL, {
      headers: { Accept: "application/json", "User-Agent": DEFILLAMA_UA },
      signal: AbortSignal.timeout(30000),
    });
    if (!protocolsRes.ok) {
      pushProviderError(errors, `DefiLlama protocols HTTP ${protocolsRes.status}`);
      return { ok: false, covered: 0, coveredSymbols: new Set(), entries: [] };
    }
    const protocolsRaw = (await protocolsRes.json()) as unknown;
    const protocols: DefiLlamaProtocol[] = Array.isArray(protocolsRaw)
      ? (protocolsRaw as DefiLlamaProtocol[])
      : [];

    const overrides = parseSlugOverrides(process.env.UNLOCK_DEFILLAMA_SLUGS);
    const daysAhead = Number(process.env.APIFY_UNLOCK_DAYS_AHEAD ?? 45) || 45;
    const now = new Date();
    let datasetFetches = 0;

    const perCoin = await mapLimit(tracked, DEFILLAMA_CONCURRENCY, async (coin) => {
      const candidates = defillamaSlugCandidates(
        coin.symbol,
        coin.name,
        coin.coingeckoId,
        protocols,
        overrides
      );
      for (const slug of candidates) {
        if (datasetFetches >= DEFILLAMA_MAX_DATASET_FETCHES) break;
        datasetFetches += 1;
        try {
          const res = await fetch(`${DEFILLAMA_DATASET_BASE}${slug}`, {
            headers: { Accept: "application/json", "User-Agent": DEFILLAMA_UA },
            signal: AbortSignal.timeout(15000),
          });
          // 404 = DefiLlama chưa có lịch cho dự án này (không phải lỗi).
          if (res.status === 404) continue;
          if (!res.ok) {
            pushProviderError(errors, `DefiLlama emissions/${slug} HTTP ${res.status}`);
            break;
          }
          const dataset = (await res.json()) as DefiLlamaDataset;
          // Tránh nhận nhầm dataset của dự án khác trùng ticker.
          if (
            dataset.gecko_id &&
            coin.coingeckoId &&
            dataset.gecko_id.toLowerCase() !== coin.coingeckoId.toLowerCase()
          ) {
            continue;
          }
          return {
            covered: true,
            entries: mapDefillamaDataset(coin.symbol, dataset, now, daysAhead),
          };
        } catch (error) {
          pushProviderError(
            errors,
            `DefiLlama ${slug} failed: ${error instanceof Error ? error.message : "Unknown"}`
          );
          break;
        }
      }
      return { covered: false, entries: [] as UnlockEntry[] };
    });

    const entries: UnlockEntry[] = [];
    const coveredSymbols = new Set<string>();
    tracked.forEach((coin, index) => {
      const result = perCoin[index];
      if (!result) return;
      if (result.covered) coveredSymbols.add(coin.symbol.trim().toUpperCase());
      entries.push(...result.entries);
    });
    return { ok: true, covered: coveredSymbols.size, coveredSymbols, entries };
  } catch (error) {
    pushProviderError(
      errors,
      `DefiLlama fetch failed: ${error instanceof Error ? error.message : "Unknown"}`
    );
    return { ok: false, covered: 0, coveredSymbols: new Set(), entries: [] };
  }
}

// ─── Nguồn bù: PatternPlus (miễn phí) + rule escrow XRP (on-chain) ──────

export interface PatternPlusRow {
  date?: string;
  token?: string;
  symbol?: string;
  name?: string;
  amount?: number | string;
  pct_total?: number | string;
  pct_circulating?: number | string;
  categories?: string[];
  types?: string[];
}

interface TrackedCoin {
  symbol: string;
  name: string;
  coingeckoId: string | null;
}

function normalizeMatchText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function patternPlusMatchesCoin(row: PatternPlusRow, coin: TrackedCoin): boolean {
  if ((row.symbol ?? "").trim().toUpperCase() !== coin.symbol.trim().toUpperCase()) {
    return false;
  }
  const rowName = normalizeMatchText(row.name ?? "");
  const coinName = normalizeMatchText(coin.name);
  if (rowName && coinName && rowName === coinName) return true;
  const cg = normalizeMatchText(coin.coingeckoId ?? "");
  const tokenSlug = normalizeMatchText(row.token ?? "");
  return Boolean(cg && tokenSlug && tokenSlug.includes(cg));
}

/** Đổi các dòng PatternPlus (180 ngày) thành entry cho coin chưa được phủ. */
export function mapPatternPlusRows(
  rows: PatternPlusRow[],
  tracked: TrackedCoin[],
  coveredSymbols: Set<string>,
  now = new Date(),
  daysAhead = 45
): UnlockEntry[] {
  const nowSec = Math.floor(now.getTime() / 1000);
  const todayStartSec = Math.floor(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000
  );
  const windowEndSec = nowSec + daysAhead * 86_400;
  const missing = tracked.filter(
    (coin) => !coveredSymbols.has(coin.symbol.trim().toUpperCase())
  );
  const entries: UnlockEntry[] = [];

  for (const row of rows) {
    const symbol = (row.symbol ?? "").trim().toUpperCase();
    const dateRaw = typeof row.date === "string" ? row.date.trim().slice(0, 10) : "";
    if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) continue;
    const tsSec = Math.floor(Date.parse(`${dateRaw}T00:00:00Z`) / 1000);
    if (!Number.isFinite(tsSec) || tsSec < todayStartSec || tsSec > windowEndSec) continue;

    const coin = missing.find((item) => patternPlusMatchesCoin(row, item));
    if (!coin) continue;

    const amount = Number(row.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const pctRaw = Number(row.pct_total ?? row.pct_circulating);
    // PatternPlus trả sẵn đơn vị phần trăm (VD 1.5819 = 1.58% total supply).
    const pct = Number.isFinite(pctRaw) && pctRaw > 0 ? pctRaw : null;
    const risk = riskFromPct(pct);
    const types = (row.types ?? []).map((t) => t.toLowerCase()).filter(Boolean);
    const categories = (row.categories ?? []).map((c) => c.trim()).filter(Boolean);
    const sourceToken = (row.token ?? symbol).trim();

    entries.push({
      symbol,
      title: `${symbol} ${types.join("/") || "token"} unlock`.slice(0, 200),
      eventDate: dateRaw,
      riskLevel: risk.level,
      riskScore: risk.score,
      description: `${formatTokenAmount(amount)} tokens${
        pct !== null ? ` (${pct.toFixed(2)}% of total supply)` : ""
      } → ${categories.slice(0, 3).join(", ") || "unlock"} (Data: PatternPlus)`.slice(0, 500),
      sourceUrl: `https://pattern.plus/token/${encodeURIComponent(sourceToken)}`,
      expiresAt: new Date(tsSec * 1000 + 86_400_000).toISOString().slice(0, 10),
    });
  }
  return entries;
}

/** Rule escrow Ripple: ngày 1 hằng tháng, 1B XRP (1% max supply). */
export function buildXrpEscrowEntries(now = new Date(), daysAhead = 45): UnlockEntry[] {
  const todayStr = now.toISOString().slice(0, 10);
  const endStr = new Date(now.getTime() + daysAhead * 86_400_000).toISOString().slice(0, 10);
  const entries: UnlockEntry[] = [];

  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();
  for (let i = 0; i < 24; i++) {
    const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-01`;
    if (dateStr > endStr) break;
    if (dateStr >= todayStr) {
      const pct = (XRP_ESCROW_MONTHLY / XRP_MAX_SUPPLY) * 100;
      const risk = riskFromPct(pct);
      entries.push({
        symbol: "XRP",
        title: "XRP escrow unlock",
        eventDate: dateStr,
        riskLevel: risk.level,
        riskScore: risk.score,
        description:
          "1,000,000,000 XRP mở khóa từ escrow Ripple ngày 1 hằng tháng " +
          "(~300M ra khỏi escrow thực tế, 70% được khóa lại; nguồn on-chain XRP Ledger).",
        sourceUrl: "https://xrp-insights.com/xrp-radar/escrow",
        expiresAt: new Date(`${dateStr}T00:00:00Z`).getTime() + 86_400_000 > 0
          ? new Date(new Date(`${dateStr}T00:00:00Z`).getTime() + 86_400_000)
              .toISOString()
              .slice(0, 10)
          : dateStr,
      });
    }
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  return entries;
}

async function fetchSupplementUnlocks(
  coveredSymbols: Set<string>,
  errors: string[]
): Promise<UnlockEntry[]> {
  const entries: UnlockEntry[] = [];
  let tracked: TrackedCoin[];
  try {
    tracked = await db
      .select({ symbol: coins.symbol, name: coins.name, coingeckoId: coins.coingeckoId })
      .from(coins);
  } catch (error) {
    pushProviderError(
      errors,
      `Supplement coins query failed: ${error instanceof Error ? error.message : "Unknown"}`
    );
    return entries;
  }
  const missing = tracked.filter(
    (coin) => !coveredSymbols.has(coin.symbol.trim().toUpperCase())
  );
  if (missing.length === 0) return entries;

  const now = new Date();
  const daysAhead = Number(process.env.APIFY_UNLOCK_DAYS_AHEAD ?? 45) || 45;
  const ppSymbols = new Set<string>();

  if (process.env.UNLOCK_PATTERNPLUS_ENABLED !== "false") {
    try {
      const res = await fetch(PATTERNPLUS_UNLOCKS_URL, {
        headers: { Accept: "application/json", "User-Agent": DEFILLAMA_UA },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        pushProviderError(errors, `PatternPlus unlocks HTTP ${res.status}`);
      } else {
        const body = (await res.json()) as { data?: unknown };
        const rows = Array.isArray(body?.data) ? (body.data as PatternPlusRow[]) : [];
        const mapped = mapPatternPlusRows(rows, tracked, coveredSymbols, now, daysAhead);
        for (const entry of mapped) {
          if (entry.symbol) ppSymbols.add(entry.symbol.trim().toUpperCase());
        }
        entries.push(...mapped);
      }
    } catch (error) {
      pushProviderError(
        errors,
        `PatternPlus unlock failed: ${error instanceof Error ? error.message : "Unknown"}`
      );
    }
  }

  // XRP: DefiLlama/PatternPlus không có lịch cliff; dùng rule escrow on-chain.
  const hasXrp = missing.some((coin) => coin.symbol.trim().toUpperCase() === "XRP");
  if (hasXrp && !ppSymbols.has("XRP")) {
    entries.push(...buildXrpEscrowEntries(now, daysAhead));
  }

  return entries;
}

export async function syncTokenUnlocks(): Promise<UnlockSyncSummary> {
  const startedAt = new Date().toISOString();
  const summary: UnlockSyncSummary = {
    configured: false,
    fetched: 0,
    matched: 0,
    upserted: 0,
    skipped: [],
    errors: [],
  };

  const ctx = { anyProviderOk: false };
  try {
    return await runSyncTokenUnlocks(summary, ctx);
  } finally {
    // Ghi kết quả (kể cả lỗi) để cảnh báo STALE của unlocks.event_risks biết
    // lần đồng bộ gần nhất có lỗi hay không. Lỗi của provider dự phòng khi
    // provider chính đã trả dữ liệu không tính là sync lỗi (chỉ log warning).
    const failed =
      summary.errors.length > 0 &&
      (!ctx.anyProviderOk || (summary.matched > 0 && summary.upserted === 0));
    await recordUnlockSyncState({
      startedAt,
      finishedAt: new Date().toISOString(),
      configured: summary.configured,
      fetched: summary.fetched,
      matched: summary.matched,
      upserted: summary.upserted,
      errors: summary.errors,
      failed,
    });
  }
}

async function runSyncTokenUnlocks(
  summary: UnlockSyncSummary,
  ctx: { anyProviderOk: boolean }
): Promise<UnlockSyncSummary> {
  let entries: UnlockEntry[] | null = null;

  // 1. DefiLlama (miễn phí). Chỉ dùng tiếp provider trả phí khi DefiLlama
  //    không phủ được coin nào của mình.
  let dlCoveredSymbols = new Set<string>();
  if (process.env.UNLOCK_DEFILLAMA_ENABLED !== "false") {
    const dl = await fetchDefillamaUnlocks(summary.errors);
    if (dl.ok) {
      ctx.anyProviderOk = true;
      dlCoveredSymbols = dl.coveredSymbols;
    }
    if (dl.ok && dl.covered > 0) entries = dl.entries;
  }

  // 1b. Bù các coin DefiLlama chưa phủ (PatternPlus + rule escrow XRP).
  //     Gộp vào entries của DefiLlama thay vì thay thế.
  const supplement = await fetchSupplementUnlocks(dlCoveredSymbols, summary.errors);
  if (supplement.length > 0) {
    ctx.anyProviderOk = true;
    entries = entries ? [...entries, ...supplement] : supplement;
  }

  // 2. Apify (trả phí, cùng dữ liệu DefiLlama).
  if (entries === null) {
    const apifyEntries = await fetchApifyUnlocks(summary.errors);
    if (apifyEntries !== null) {
      entries = apifyEntries;
      ctx.anyProviderOk = true;
    }
  }

  // 3. UNLOCK_DATA_URL (tự host / thủ công).
  if (entries === null) {
    const url = process.env.UNLOCK_DATA_URL;
    if (!url) return summary;
    summary.configured = true;

    try {
      const res = await fetch(url, {
        headers: process.env.UNLOCK_DATA_API_KEY
          ? { Authorization: `Bearer ${process.env.UNLOCK_DATA_API_KEY}` }
          : {},
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        summary.errors.push(`UNLOCK_DATA_URL returned HTTP ${res.status}`);
        return summary;
      }
      const body = (await res.json()) as unknown;
      entries = Array.isArray(body) ? (body as UnlockEntry[]) : [];
      ctx.anyProviderOk = true;
    } catch (error) {
      summary.errors.push(
        `Fetch failed: ${error instanceof Error ? error.message : "Unknown"}`
      );
      return summary;
    }
  }

  summary.configured = true;
  summary.fetched = entries.length;

  // Khử trùng theo (symbol, ngày): chạy job và bấm tay cùng lúc có thể tạo
  // hai bản ghi event_risks trùng, và insert trùng externalId trong cùng một
  // chunk làm upsert catalyst lỗi.
  const seen = new Set<string>();
  // Theo dõi dòng provider đã ghi để dọn dòng cũ (VD 45 dòng TIA trước khi gộp
  // theo tháng) sau khi sync sạch, tránh P4 vẫn cộng bonus từ dữ liệu cũ.
  const syncedDatesByCoin = new Map<number, Set<string>>();

  for (const entry of entries) {
    const symbol = entry.symbol?.trim().toUpperCase();
    const eventDate =
      typeof entry.eventDate === "string" ? entry.eventDate.trim().slice(0, 10) : "";
    if (!symbol || !eventDate || !entry.title) {
      summary.skipped.push({ symbol: symbol ?? "?", reason: "Missing symbol/title/eventDate" });
      continue;
    }
    const dedupeKey = `${symbol}|${eventDate}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    entry.eventDate = eventDate;

    try {
      const [coin] = await db
        .select({ id: coins.id, symbol: coins.symbol })
        .from(coins)
        // So không phân biệt hoa/thường (index unique là upper(symbol)).
        .where(sql`upper(${coins.symbol}) = ${symbol}`)
        .limit(1);
      if (!coin) {
        summary.skipped.push({ symbol, reason: "Coin not tracked" });
        continue;
      }
      summary.matched++;

      const riskLevel = (entry.riskLevel ?? "MEDIUM").toUpperCase();
      const riskScore =
        entry.riskScore !== undefined && entry.riskScore !== null && String(entry.riskScore) !== ""
          ? Number(entry.riskScore)
          : (RISK_LEVEL_SCORE[riskLevel] ?? 50);

      const existing = await db
        .select({ id: eventRisks.id })
        .from(eventRisks)
        .where(
          and(
            eq(eventRisks.coinId, coin.id),
            eq(eventRisks.eventDate, entry.eventDate),
            eq(eventRisks.eventType, "TOKEN_UNLOCK")
          )
        )
        .limit(1);

      const values = {
        coinId: coin.id,
        narrativeId: null,
        eventType: "TOKEN_UNLOCK",
        eventDate: entry.eventDate,
        riskLevel,
        riskScore: String(riskScore),
        title: entry.title.slice(0, 200),
        description: entry.description ?? null,
        sourceUrl: entry.sourceUrl ?? null,
        isActive: true,
        expiresAt: entry.expiresAt ?? null,
      };

      if (existing.length > 0) {
        await db.update(eventRisks).set(values).where(eq(eventRisks.id, existing[0].id));
      } else {
        await db.insert(eventRisks).values(values);
      }
      summary.upserted++;
      let dates = syncedDatesByCoin.get(coin.id);
      if (!dates) {
        dates = new Set<string>();
        syncedDatesByCoin.set(coin.id, dates);
      }
      dates.add(eventDate);
    } catch (error) {
      summary.errors.push(`${symbol}: ${error instanceof Error ? error.message : "Unknown"}`);
    }
  }

  // Dọn dòng unlock do provider sinh trước đây nhưng không còn trong lịch hiện
  // tại (chỉ chạy khi lượt sync không có lỗi để tránh xoá nhầm khi nguồn lỗi).
  if (summary.errors.length === 0) {
    for (const [coinId, dates] of syncedDatesByCoin) {
      try {
        await db
          .update(eventRisks)
          .set({ isActive: false })
          .where(
            and(
              eq(eventRisks.coinId, coinId),
              eq(eventRisks.eventType, "TOKEN_UNLOCK"),
              eq(eventRisks.isActive, true),
              notInArray(eventRisks.eventDate, [...dates]),
              or(
                inArray(eventRisks.sourceUrl, [
                  "https://defillama.com/unlocks",
                  "https://xrp-insights.com/xrp-radar/escrow",
                ]),
                like(eventRisks.sourceUrl, "https://pattern.plus/token/%")
              )
            )
          );
      } catch (error) {
        summary.errors.push(
          `prune ${coinId}: ${error instanceof Error ? error.message : "Unknown"}`
        );
      }
    }
  }

  return summary;
}
