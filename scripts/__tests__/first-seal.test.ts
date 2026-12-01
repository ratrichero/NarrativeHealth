// SNAPSHOT-02-FIRST-SEAL — test `scripts/first-seal.sh` như nó được chạy TRÊN
// VPS, nhưng với psql/npx/curl giả trong PATH.
//
// Script này là thứ duy nhất trong cụm snapshot chạm DB production mà trước đây
// không có test nào: nó migrate, POST chốt, rồi ghi neo. Ba chỗ sai sẽ không ai
// thấy cho tới khi đã muộn — URL `postgresql+asyncpg://` không cho psql hiểu,
// thiếu `DATABASE_URL` mà vẫn chạy tiếp, và ghi neo trùng khi `created:false`.
//
// Cách chạy: copy script vào một thư mục tạm đóng vai repo root (script `cd` lên
// thư mục cha của chính nó), nên không đọc `.env` thật của repo và không chạm
// DB/endpoint thật. `node` là node thật (script dùng `node -e` để đọc response).
// Mọi file test dùng (bin/, log, response, neo) đều nằm trong thư mục tạm đó;
// riêng `/tmp/first-seal-migrate.log` và `/tmp/first-seal-response.json` là
// đường dẫn cứng trong script nên hai lượt chạy song song sẽ dùng chung.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

jest.setTimeout(30_000);

const run = promisify(execFile);
const SCRIPT_SOURCE = join(process.cwd(), "scripts/first-seal.sh");

const DAY = "2026-11-23";
const PAYLOAD_HASH = "a".repeat(64);
const HEAD = "b".repeat(64);

/** Response của POST /api/track-record/snapshots, đúng shape route trả về. */
function sealResponse(created: boolean): string {
  return JSON.stringify({
    success: true,
    data: {
      created,
      entry: {
        day: DAY,
        payloadHash: PAYLOAD_HASH,
        metricsVersion: "track-record-v11",
      },
      head: HEAD,
    },
  });
}

let root: string;
let binDir: string;
let logDir: string;
let responseFile: string;
let anchorFile: string;

/** Ghi một stub shell vào binDir; `name` là lệnh script sẽ gọi. */
async function stub(name: string, body: string) {
  const path = join(binDir, name);
  await writeFile(path, `#!/usr/bin/env bash\n${body}\n`, "utf8");
  await chmod(path, 0o755);
}

async function setupStubs() {
  // psql: ghi lại đúng argv để test đọc được URL đã chuẩn hoá. Query nhiều dòng
  // được gộp thành một dòng, nên mỗi dòng log là một lượt gọi trọn vẹn.
  await stub(
    "psql",
    `printf '%s\\n' "$*" | tr '\\n' ' ' >> "${join(logDir, "psql.log")}"\nexit 0`
  );
  // npx: runner migrate in ra tên file như thật, không có "ERROR".
  await stub(
    "npx",
    `printf '%s\\n' "$*" >> "${join(logDir, "npx.log")}"\n` +
      `echo "applied 0040_track_record_snapshots.sql"\n` +
      `echo "applied 0041_track_record_snapshot_anchor.sql"\n` +
      `exit 0`
  );
  // curl: giả lập HTTP. Ghi body vào file của `-o`, in status code của `-w`.
  await stub(
    "curl",
    `printf '%s\\n' "$*" >> "${join(logDir, "curl.log")}"\n` +
      `out=""\n` +
      `while [[ $# -gt 0 ]]; do\n` +
      `  [[ "$1" == "-o" ]] && out="$2"\n` +
      `  shift\n` +
      `done\n` +
      `[[ -n "$out" ]] && cp "\${STUB_RESPONSE:?}" "$out"\n` +
      `printf '%s' "\${STUB_HTTP_CODE:-200}"\n`
  );
}

interface SealRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** Chạy script trong thư mục tạm; `env` phủ lên env sạch của test. */
async function runSeal(
  args: string[] = [],
  env: Record<string, string | undefined> = {}
): Promise<SealRun> {
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    HOME: process.env.HOME ?? root,
    NODE_ENV: "test",
    BASE_URL: "http://127.0.0.1:9",
    STUB_RESPONSE: responseFile,
    STUB_HTTP_CODE: "200",
    DATABASE_URL: "postgresql://user:pass@db.internal:5432/narrative",
    SCHEDULER_CATALYST_TOKEN: "stub-token",
    ANCHOR_FILE: anchorFile,
  };
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }

  try {
    const { stdout, stderr } = await run("bash", [join(root, "scripts/first-seal.sh"), ...args], {
      cwd: root,
      env: merged,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

async function readLog(name: string): Promise<string> {
  try {
    return await readFile(join(logDir, name), "utf8");
  } catch {
    return "";
  }
}

/** Các lượt gọi psql; mỗi phần tử là một lượt (query nhiều dòng đã gộp). */
async function psqlCalls(): Promise<string[]> {
  return (await readLog("psql.log")).trim().split("\n");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "first-seal-"));
  binDir = join(root, "bin");
  logDir = join(root, "logs");
  await mkdir(binDir);
  await mkdir(logDir);
  await mkdir(join(root, "scripts"));
  const script = await readFile(SCRIPT_SOURCE, "utf8");
  await writeFile(join(root, "scripts/first-seal.sh"), script, "utf8");
  responseFile = join(root, "response.json");
  await writeFile(responseFile, sealResponse(true), "utf8");
  anchorFile = join(root, "anchor.log");
  await setupStubs();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("first-seal.sh — DATABASE_URL", () => {
  // Backend Python để URL dạng `postgresql+asyncpg://` trong .env; psql không
  // hiểu scheme đó. Cùng một bất biến cho cả hai đầu vào: MỌI lượt psql (preflight
  // và lượt liệt kê cột) đều nhận `postgresql://` thuần, và URL thường không bị
  // sửa gì.
  for (const scheme of ["postgresql+asyncpg://", "postgresql://"]) {
    it(`DATABASE_URL ${scheme} → psql nhận URL postgresql:// thuần`, async () => {
      const result = await runSeal([], {
        DATABASE_URL: `${scheme}user:pass@db.internal:5432/narrative`,
      });

      expect(result.code).toBe(0);
      const calls = await psqlCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call).toContain("postgresql://user:pass@db.internal:5432/narrative");
        expect(call).not.toContain("asyncpg");
      }
      // Bước 3 (liệt kê cột) cũng phải đi qua URL đó, không chỉ preflight.
      const columnQuery = calls.filter((call) => call.includes("information_schema.columns"));
      expect(columnQuery).toHaveLength(1);
    });
  }

  // `${DATABASE_URL:-}` làm biến chưa đặt và biến rỗng thành cùng một giá trị,
  // nên hai ca chỉ khác đầu vào — cùng một test, hai tham số.
  for (const [label, value] of [
    ["chưa đặt", undefined],
    ["rỗng", ""],
  ] as const) {
    it(`DATABASE_URL ${label} → exit 1, báo rõ, không chạm DB`, async () => {
      const result = await runSeal([], { DATABASE_URL: value });

      expect(result.code).toBe(1);
      expect(result.stderr).toContain("thiếu DATABASE_URL");
      expect(await readLog("npx.log")).toBe("");
      expect(await readLog("psql.log")).toBe("");
    });
  }
});

describe("first-seal.sh — neo append-only", () => {
  it("created:true → ghi đúng một dòng neo", async () => {
    const result = await runSeal();

    expect(result.code).toBe(0);
    const lines = (await readFile(anchorFile, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    // day/hash/head phải lấy từ response của POST (không tự đoán); đuôi createdAt
    // đúng định dạng ISO giây để verify-snapshot --anchor-file đọc thẳng được.
    expect(lines[0]).toContain(
      `[SNAPSHOT-ANCHOR] day=${DAY} payloadHash=${PAYLOAD_HASH} head=${HEAD} metricsVersion=track-record-v11 createdAt=`
    );
    expect(lines[0]).toMatch(/ createdAt=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("created:false → không ghi neo (ngày đã chốt trước đó)", async () => {
    await writeFile(responseFile, sealResponse(false), "utf8");
    const result = await runSeal();

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("bỏ qua ghi neo");
    expect(existsSync(anchorFile)).toBe(false);
  });

  it("POST thất bại (409) → exit 1, không ghi neo", async () => {
    await writeFile(responseFile, JSON.stringify({ success: false }), "utf8");
    const result = await runSeal([], { STUB_HTTP_CODE: "409" });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 409");
    expect(existsSync(anchorFile)).toBe(false);
  });

  it("thiếu SCHEDULER_CATALYST_TOKEN → exit 1 trước khi gọi endpoint", async () => {
    const result = await runSeal([], { SCHEDULER_CATALYST_TOKEN: undefined });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("thiếu SCHEDULER_CATALYST_TOKEN");
    expect(await readLog("curl.log")).toBe("");
  });
});

describe("first-seal.sh verify", () => {
  it("thiếu base-url → lỗi đúng cách dùng", async () => {
    const result = await runSeal(["verify"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("dùng: first-seal.sh verify <base-url> <anchor-file>");
  });

  it("thiếu anchor-file → lỗi đúng cách dùng", async () => {
    const result = await runSeal(["verify", "https://track.example.com"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("thiếu anchor-file");
  });
});
