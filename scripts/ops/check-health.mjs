#!/usr/bin/env node
/**
 * Ops health probe for cron/systemd-timer.
 *
 *   OPS_STATUS_URL=http://127.0.0.1:3000/api/admin/ops-status \
 *   OPS_COOKIE="session=..." \
 *   OPS_ALERT_WEBHOOK_URL=https://hooks.slack.com/... \
 *   node scripts/ops/check-health.mjs
 *
 * Exits 1 when something needs attention. If OPS_ALERT_WEBHOOK_URL is set,
 * posts { text } with the same summary. Safe to run every 5-15 minutes.
 */
const url = process.env.OPS_STATUS_URL ?? "http://127.0.0.1:3000/api/admin/ops-status";
const cookie = process.env.OPS_COOKIE;
const webhook = process.env.OPS_ALERT_WEBHOOK_URL;

const res = await fetch(url, {
  headers: cookie ? { cookie } : undefined,
  cache: "no-store",
});
if (!res.ok) {
  console.error(`ops-status HTTP ${res.status}`);
  process.exit(1);
}
const body = await res.json();
if (!body?.success) {
  console.error(`ops-status error: ${body?.error ?? "unknown"}`);
  process.exit(1);
}

const data = body.data;
const problems = [];
if (data.running) {
  const started = new Date(data.running.startedAt).getTime();
  const minutes = Math.round((Date.now() - started) / 60_000);
  if (Number.isFinite(minutes) && minutes > Number(process.env.OPS_RUNNING_MAX_MINUTES ?? 120)) {
    problems.push(`scheduler ${data.running.jobName} chạy ${minutes} phút`);
  }
}
if (data.lastFailed) {
  problems.push(
    `scheduler lỗi gần nhất: ${data.lastFailed.jobName} — ${String(data.lastFailed.errorMessage ?? "").slice(0, 160)}`
  );
}

const stale = (value, hours, label) => {
  if (!value) return problems.push(`${label}: chưa có dữ liệu`);
  const age = (Date.now() - new Date(value).getTime()) / 3_600_000;
  if (age > hours) problems.push(`${label}: cũ ${Math.round(age)}h (ngưỡng ${hours}h)`);
};
stale(data.freshness.pricesDate, data.thresholds.priceHours, "giá");
stale(data.freshness.catalystFetchedAt, data.thresholds.catalystHours, "catalyst");
stale(data.freshness.eventsCreatedAt, data.thresholds.eventHours, "event");

if (problems.length === 0) {
  console.log("ops OK");
  process.exit(0);
}

const text = `[OPS] ${problems.length} vấn đề\n- ${problems.join("\n- ")}`;
console.error(text);
if (webhook) {
  try {
    await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  } catch (error) {
    console.error("webhook failed:", error instanceof Error ? error.message : error);
  }
}
process.exit(1);
