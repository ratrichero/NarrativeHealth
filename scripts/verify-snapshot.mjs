#!/usr/bin/env node
// SNAPSHOT-02-VERIFY — kiểm độc lập bản chụp track record, KHÔNG cần tin app.
//
// Công cụ này cố tình tự chứa: chỉ Node >= 18 (fetch + node:crypto), không
// import gì từ repo, không cần cài package. Người ngoài copy một file là chạy
// được — đó là điểm của nó.
//
// Nó làm bốn việc:
//   1. Tải payload của từng ngày qua GET /api/track-record/snapshots/<ngày>.
//   2. Tự băm lại payload → so với `payloadHash` đã công bố (bắt payload bị đổi),
//      và kiểm payload còn mang `snapshot.capturedAt` (v2) — thời điểm chụp nằm
//      trong hash, không phải ở cột `created_at` sửa được.
//   3. Tự tính lại `headHash = sha256("head-v1|day|payloadHash|prevHead")` và so
//      với head ĐÃ NEO NGOÀI (`--head`, hoặc file neo qua `--anchor-file`: dòng
//      `[SNAPSHOT-ANCHOR]` trong log, HAY tin nhắn neo dán từ Telegram với các
//      dòng `day:` / `payloadHash:` / `head:`). Đây mới là phần chống sửa lịch
//      sử: hash trong DB tự nó không chứng minh được gì.
//   4. Đối chiếu DANH SÁCH ngày với bản đã neo: ngày có trong file/log neo mà
//      không còn trong danh sách bản chụp = dòng đã bị xoá khỏi DB. Health chỉ
//      báo lỗ giữa chuỗi là `warn` (không chốt bù được), nên đây là chỗ duy nhất
//      phát hiện được việc xoá một dòng GIỮA chuỗi.
//
// Dùng:
//   node scripts/verify-snapshot.mjs --base-url https://example.com
//   node scripts/verify-snapshot.mjs --base-url https://example.com --head <hash>
//   node scripts/verify-snapshot.mjs --anchor-file anchors.log --days 90
//   node scripts/verify-snapshot.mjs --anchor-file telegram-anchor.txt --days 25
//   node scripts/verify-snapshot.mjs --day 2026-11-23 --base-url ...   (một ngày)
//
// Thoát 0 = mọi thứ khớp; 1 = có ít nhất một chỗ lệch (in rõ chỗ nào).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const GENESIS_PREV_HEAD = "0".repeat(64);
const DEFAULT_DAYS = 30;

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[arg.slice(2)] = next;
        i += 1;
      } else {
        flags[arg.slice(2)] = true;
      }
    }
  }
  return flags;
}

/** PHẢI giống canonicalJson trong src/lib/backtest/snapshot.ts từng byte. */
function canonicalJson(value) {
  const encode = (node) => {
    if (node === null || node === undefined) return "null";
    const type = typeof node;
    if (type === "number") return Number.isFinite(node) ? String(node) : "null";
    if (type === "boolean") return node ? "true" : "false";
    if (type === "string") return JSON.stringify(node);
    if (Array.isArray(node)) return `[${node.map(encode).join(",")}]`;
    if (type === "object") {
      const keys = Object.keys(node)
        .filter((key) => node[key] !== undefined)
        .sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${encode(node[key])}`).join(",")}}`;
    }
    return "null";
  };
  return encode(value);
}

function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function payloadHashOf(payload, schemaVersion) {
  return sha256Hex(`v${schemaVersion}|${canonicalJson(payload)}`);
}

function headHashOf(day, payloadHash, prevHead) {
  return sha256Hex(`head-v1|${day}|${payloadHash}|${prevHead}`);
}

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const body = await response.text();
  let parsed = null;
  try {
    parsed = body ? JSON.parse(body) : null;
  } catch {
    throw new Error(`${url} trả JSON không đọc được (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new Error(
      `${url} → HTTP ${response.status}${parsed?.error ? `: ${parsed.error}` : ""}`
    );
  }
  return parsed;
}

/**
 * Đọc neo từ file văn bản → Map theo ngày. Hai định dạng được nhận:
 *
 *   1. Dòng log một hàng: `[SNAPSHOT-ANCHOR] day=… payloadHash=… head=…`
 *      (log scheduler/refresh, file `SNAPSHOT_ANCHOR_FILE`).
 *   2. Tin nhắn neo dán từ Telegram (đúng `buildSnapshotAnchorText`): khối
 *      nhiều dòng `day: …` / `payloadHash: …` / `head: …`, KHÔNG có prefix
 *      `[SNAPSHOT-ANCHOR]`. Tin nhắn là bản neo người vận hành hay giữ nhất,
 *      nên phải dùng thẳng làm `--anchor-file` được.
 *
 * Khối tin nhắn được chốt ngay khi đủ cả ba field (`day`, `payloadHash`,
 * `head`) — thứ tự các dòng không quan trọng; `day:` mới bắt đầu khối mới
 * (nên hai tin dán liền nhau không trộn field của nhau), và cuối file cũng
 * chốt khối đang mở. Thiếu field nào thì bỏ khối đó — thà báo "không có neo"
 * còn hơn đối chiếu với neo nửa vời.
 */
function parseAnchorLines(text) {
  const anchors = new Map();
  let block = null;

  // Lần neo sau (nếu có) thắng: đó là bản đã gửi ra ngoài muộn nhất.
  const commit = () => {
    if (block && block.day && block.payloadHash && block.head) {
      anchors.set(block.day, { payloadHash: block.payloadHash, head: block.head });
    }
    block = null;
  };

  for (const line of text.split("\n")) {
    if (line.includes("[SNAPSHOT-ANCHOR]")) {
      commit();
      const day = /day=(\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
      const payloadHash = /payloadHash=([0-9a-f]{64})/.exec(line)?.[1];
      const head = /\bhead=([0-9a-f]{64})/.exec(line)?.[1];
      if (day && payloadHash && head) anchors.set(day, { payloadHash, head });
      continue;
    }

    const day = /^\s*day:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(line)?.[1];
    if (day) {
      commit();
      block = { day };
      continue;
    }
    if (!block) continue;

    const payloadHash = /^\s*payloadHash:\s*([0-9a-f]{64})\s*$/i.exec(line)?.[1];
    if (payloadHash) {
      block.payloadHash = payloadHash;
    }
    const head = /^\s*head:\s*([0-9a-f]{64})\s*$/i.exec(line)?.[1];
    if (head) {
      block.head = head;
    }
    // Chốt ngay khi đủ cả ba field, bất kể thứ tự xuất hiện.
    if (block.day && block.payloadHash && block.head) commit();
  }
  commit();

  return anchors;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const baseUrl = String(
    flags["base-url"] ?? process.env.NARRATIVEHEALTH_BASE_URL ?? "http://localhost:3000"
  ).replace(/\/+$/, "");
  const days = Number(flags.days ?? DEFAULT_DAYS);
  const failures = [];
  const notes = [];

  const fail = (day, message) => failures.push(`${day}: ${message}`);

  let anchors = new Map();
  if (typeof flags["anchor-file"] === "string") {
    anchors = parseAnchorLines(await readFile(flags["anchor-file"], "utf8"));
    if (anchors.size === 0) {
      console.warn(
        `[cảnh báo] ${flags["anchor-file"]} không có neo nào đọc được ` +
          "(cần dòng [SNAPSHOT-ANCHOR] day=… payloadHash=… head=…, hoặc khối tin nhắn " +
          "có đủ day: / payloadHash: / head:)."
      );
    }
  }
  const anchoredHead = typeof flags.head === "string" ? flags.head : null;
  const singleDay = typeof flags.day === "string" ? flags.day : null;

  let list = null;
  if (!singleDay) {
    list = await getJson(
      `${baseUrl}/api/track-record/snapshots?limit=${Number.isFinite(days) ? days : DEFAULT_DAYS}`
    );
  }

  const entries = singleDay
    ? [{ day: singleDay }]
    : (list?.data?.entries ?? []);

  if (entries.length === 0) {
    console.error(`Không có bản chụp nào để kiểm ở ${baseUrl}.`);
    return 1;
  }

  console.log(`Kiểm ${entries.length} bản chụp tại ${baseUrl}`);
  let previous = null;
  let last = null;

  for (const listed of entries) {
    const day = listed.day;
    let bundle;
    try {
      const response = await getJson(`${baseUrl}/api/track-record/snapshots/${day}`);
      bundle = response.data;
    } catch (error) {
      fail(day, `không tải được payload (${error.message})`);
      continue;
    }

    // Dùng đúng phiên bản băm mà API công bố đã sinh hash CHO DÒNG NÀY. Ưu tiên
    // `schemaVersion` của chính bundle (dòng chốt trước v2 được băm bằng `v1|`);
    // `hashRules.schemaVersion` là luật của bản chốt mới nên không dùng thẳng.
    const schemaVersion =
      bundle.schemaVersion ?? listed.schemaVersion ?? bundle.hashRules?.schemaVersion ?? 1;
    const capturedAt =
      bundle.payload && typeof bundle.payload === "object"
        ? bundle.payload.snapshot?.capturedAt
        : undefined;

    // 0. v2: payload phải mang `snapshot.capturedAt`. Dòng v1 hợp lệ thì không
    // đòi field này — đó là khác biệt giữa "dòng cũ" và "dòng bị sửa".
    if (schemaVersion >= 2 && typeof capturedAt !== "string") {
      fail(
        day,
        "payload thiếu snapshot.capturedAt — thời điểm chụp phải nằm trong payload_hash"
      );
    }

    // 1. Payload tự băm phải khớp `payloadHash` đã công bố.
    const recomputedPayloadHash = payloadHashOf(bundle.payload, schemaVersion);
    if (recomputedPayloadHash !== bundle.payloadHash) {
      fail(
        day,
        `payloadHash lệch — DB/API công bố ${bundle.payloadHash}, tự băm được ${recomputedPayloadHash}`
      );
    }
    if (listed.payloadHash && listed.payloadHash !== bundle.payloadHash) {
      fail(day, `payloadHash trong list (${listed.payloadHash}) khác bundle (${bundle.payloadHash})`);
    }

    // 2. Neo: head tính từ (ngày, payloadHash tự băm, prevHead) phải khớp head công bố.
    const recomputedHead = headHashOf(day, recomputedPayloadHash, bundle.prevHead);
    if (recomputedHead !== bundle.headHash) {
      fail(
        day,
        `headHash lệch — công bố ${bundle.headHash}, tự tính được ${recomputedHead}`
      );
    }
    if (listed.headHash && listed.headHash !== bundle.headHash) {
      fail(day, `headHash trong list (${listed.headHash}) khác bundle (${bundle.headHash})`);
    }

    // 3. Chuỗi liền mạch: prevHead của ngày này phải là head của ngày trước.
    if (previous && bundle.prevHead !== previous.headHash) {
      fail(day, `prevHead (${bundle.prevHead}) không nối vào head ngày ${previous.day}`);
    }
    if (!previous && singleDay && bundle.prevHead !== GENESIS_PREV_HEAD) {
      notes.push(`ngày ${day} không phải bản đầu (prevHead khác genesis) — chuỗi trước đó không kiểm trong lượt này`);
    }

    // 4. So với bản ĐÃ NEO NGOÀI, nếu có.
    const anchor = anchors.get(day);
    if (anchor) {
      if (anchor.payloadHash !== bundle.payloadHash) {
        fail(day, `payloadHash khác bản đã neo (${anchor.payloadHash} → ${bundle.payloadHash})`);
      }
      if (anchor.head !== bundle.headHash) {
        fail(day, `headHash khác bản đã neo (${anchor.head} → ${bundle.headHash})`);
      }
    }

    console.log(
      `  OK ${day}  payloadHash=${recomputedPayloadHash.slice(0, 12)}…  head=${recomputedHead.slice(0, 12)}…  captured=${
        typeof capturedAt === "string" ? capturedAt : "—"
      }${anchor ? "  [đã đối chiếu neo]" : ""}`
    );
    previous = { day, headHash: bundle.headHash };
    last = { day, headHash: bundle.headHash, bundle };
  }

  if (anchoredHead) {
    if (!last) {
      fail("(toàn bộ)", "không kiểm được ngày nào nên không so được --head");
    } else if (last.headHash !== anchoredHead) {
      fail(last.day, `head cuối (${last.headHash}) khác head đã neo (${anchoredHead})`);
    } else {
      console.log(`  OK head cuối khớp head đã neo: ${anchoredHead}`);
    }
  }

  // 5. Ngày đã neo ngoài nhưng không còn trong danh sách bản chụp.
  //
  // Danh sách trả các dòng MỚI NHẤT rồi sắp cũ → mới, nên ngày neo cũ hơn dòng
  // đầu chỉ là ngoài cửa sổ `--days` (ghi chú), còn nằm trong dải đã kiểm hoặc
  // mới hơn dòng cuối nghĩa là dòng đó đã bị xoá khỏi DB. Đây là thứ health
  // không còn nói được sau khi lỗ giữa chuỗi hạ xuống `warn`.
  if (!singleDay && anchors.size > 0) {
    const listed = new Set(entries.map((entry) => entry.day));
    const firstDay = entries[0]?.day;
    for (const day of [...anchors.keys()].sort()) {
      if (listed.has(day)) continue;
      // Ngày neo nằm ngoài danh sách trả về: có thể chỉ là ngoài cửa sổ
      // `--days`, cũng có thể là dòng đã bị xoá khỏi DB. Chỉ còn cách gọi
      // thẳng GET /api/track-record/snapshots/<ngày>: 404 = đã bị xoá (fail),
      // 200 = còn tồn tại, chỉ ngoài cửa sổ (ghi chú).
      let exists = false;
      let fetchError = null;
      try {
        await getJson(`${baseUrl}/api/track-record/snapshots/${day}`);
        exists = true;
      } catch (error) {
        fetchError = error;
        exists = !String(error?.message ?? "").includes("HTTP 404");
      }
      if (fetchError && exists) {
        fail(day, `không kiểm tra được ngày neo (${fetchError.message})`);
        continue;
      }
      if (!exists) {
        fail(
          day,
          `có trong bản neo ngoài (head ${anchors.get(day).head.slice(0, 12)}…) nhưng THIẾU trong danh sách bản chụp — dòng đã bị xoá khỏi DB`
        );
        continue;
      }
      if (day < firstDay) {
        notes.push(
          `ngày ${day} có trong bản neo nhưng nằm ngoài cửa sổ ${entries.length} ngày vừa kiểm (từ ${firstDay}) — còn tồn tại, chưa đối chiếu`
        );
      } else {
        notes.push(
          `ngày ${day} có trong bản neo, còn tồn tại nhưng không nằm trong danh sách ${entries.length} ngày vừa kiểm`
        );
      }
    }
  }

  for (const note of notes) console.warn(`[ghi chú] ${note}`);

  if (!anchors.size && !anchoredHead) {
    const message =
      "Không có head neo ngoài (--head hoặc --anchor-file). Phần payload hash vẫn kiểm được, " +
      "nhưng KHÔNG chứng minh được lịch sử chưa bị viết lại: dùng head đã gửi tới kênh alert/log scheduler.";
    // `--require-anchor` cho lượt kiểm KHÔNG chạy trên máy chủ: nếu không đối
    // chiếu được với bản đã in ra ngoài thì lượt kiểm đó không chứng minh gì
    // thêm, nên phải fail thay vì chỉ cảnh báo.
    if (flags["require-anchor"] === true || flags["require-anchor"] === "true") {
      fail("(toàn bộ)", message);
    } else {
      console.warn(`[cảnh báo] ${message}`);
    }
  }

  if (failures.length > 0) {
    console.error(`\nTHẤT BẠI — ${failures.length} vấn đề:`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    return 1;
  }

  console.log(
    `\nTẤT CẢ KHỚP — ${entries.length} ngày kiểm xong${
      anchors.size > 0 ? `, đối chiếu ${anchors.size} dòng neo` : ""
    }.`
  );
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`Lỗi: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
