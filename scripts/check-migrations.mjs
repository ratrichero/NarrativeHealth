#!/usr/bin/env node
/**
 * Kiểm tra vệ sinh thư mục migration: mọi file .sql phải có tiền tố 4 chữ số
 * và dãy phải liên tục từ 0001. Thiếu số = một migration bị bỏ quên/rơi khỏi
 * commit, đúng loại sự cố đã xảy ra với fix dedupe coin (0044).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.cwd(), "drizzle", "migrations");
const files = readdirSync(dir).filter((name) => name.endsWith(".sql"));

/**
 * Nợ lịch sử: 0038–0041 được tạo song song ở hai nhánh khác nhau và đã
 * chạy trên prod, nên không đánh số lại được. Vẫn cảnh báo, nhưng không chặn;
 * số trùng MỚI thì chặn.
 */
const LEGACY_DUPLICATE_NUMBERS = new Set([38, 39, 40, 41]);

const problems = [];
const warnings = [];
const numbers = new Map();

for (const file of files) {
  const match = /^(\d{4})_.+\.sql$/.exec(file);
  if (!match) {
    problems.push(`tên file không đúng dạng NNNN_ten.sql: ${file}`);
    continue;
  }
  const number = Number(match[1]);
  if (numbers.has(number)) {
    const message = `trùng số ${match[1]}: ${numbers.get(number)} và ${file}`;
    if (LEGACY_DUPLICATE_NUMBERS.has(number)) warnings.push(message);
    else problems.push(message);
  }
  numbers.set(number, file);
}

const sorted = [...numbers.keys()].sort((a, b) => a - b);
for (let index = 0; index < sorted.length; index += 1) {
  const expected = index + 1;
  if (sorted[index] !== expected) {
    problems.push(
      `dãy số không liên tục: mong đợi ${String(expected).padStart(4, "0")}, thấy ${String(sorted[index]).padStart(4, "0")}`
    );
    break;
  }
}

for (const warning of warnings) console.warn(`WARN  ${warning} (nợ lịch sử, đã chạy trên prod)`);

if (problems.length > 0) {
  console.error("check:migrations FAIL");
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}

console.log(`check:migrations OK — ${files.length} migration, liên tục 0001..${String(sorted.length).padStart(4, "0")}`);
