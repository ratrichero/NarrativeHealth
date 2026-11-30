#!/usr/bin/env node
/**
 * ENV-TRACKED — chặn file `.env` thật bị commit.
 *
 * `.gitignore` chỉ bảo vệ người tạo file mới; `git add -f`, file đã track từ trước
 * hoặc `.env` nằm trong thư mục con vẫn lọt vào PR. Script này soi danh sách file
 * Git đang track và fail nếu có file env thật.
 *
 * Chỉ cho phép template: `.env.example`, `.env.sample`, `.env.template`.
 *
 * Dùng:
 *   node scripts/check-tracked-secrets.js            # soi `git ls-files`
 *   node scripts/check-tracked-secrets.js a/.env b/.env.example   # soi danh sách cho trước
 *
 * Exit: 0 = sạch, 1 = có file env thật đang bị track.
 */
const { execFileSync } = require("node:child_process");

const ALLOWED_TEMPLATES = [/^\.env\.example$/, /^\.env\.sample$/, /^\.env\.template$/];
const ENV_FILE_RE = /(^|\/)\.env(\.[^/]+)?$/;

function baseName(file) {
  const normalized = file.replace(/\\/g, "/");
  return normalized.split("/").pop() || "";
}

/** True khi path là file env thật (không phải template). */
function isForbiddenPath(file) {
  if (typeof file !== "string" || file.length === 0) return false;
  const normalized = file.replace(/\\/g, "/");
  if (!ENV_FILE_RE.test(normalized)) return false;
  const base = baseName(normalized);
  return !ALLOWED_TEMPLATES.some((pattern) => pattern.test(base));
}

/** Lọc danh sách path, trả về các file env thật. */
function findForbidden(files) {
  return (files || []).filter(isForbiddenPath);
}

function listTrackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  return out.split("\0").filter(Boolean);
}

function main(argv) {
  let files;
  try {
    files = argv.length > 0 ? argv : listTrackedFiles();
  } catch (error) {
    console.error("✖ Không đọc được danh sách file Git:", error && error.message);
    return 2;
  }

  const bad = findForbidden(files);
  if (bad.length > 0) {
    console.error("✖ Có file .env thật đang bị Git track — gỡ khỏi index và xoá khỏi lịch sử:");
    for (const file of bad) console.error(`   - ${file}`);
    console.error("   git rm --cached <file>   (và rotate mọi secret đã lộ)");
    return 1;
  }

  console.log(`✔ Không có file .env thật nào bị track (${files.length} file đã kiểm).`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { isForbiddenPath, findForbidden, main };
