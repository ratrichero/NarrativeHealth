// TELEGRAM-ADMIN-BOT — nối `AdminBotDeps` với DB, chat orchestrator và refresh.
//
// Chỉ module này chạm DB/LLM/mạng. Phần định tuyến + format nằm ở
// `admin-bot.ts` để test không cần DB.

import { and, desc, eq, notLike, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appSettings,
  features,
  healthScores,
  narrativeHealth,
  p3NarrativeIntelligence,
  schedulerLogs,
} from "@/db/schema";
import { ensureSession, runChatTurn } from "@/lib/chat/orchestrator";
import { executeChatTool } from "@/lib/chat/tools";
import { sendTelegramMessage } from "@/lib/services/alert-delivery.service";
import { splitTelegramText, type AdminBotDeps } from "./admin-bot";

const ADMIN_CHAT_SESSION_ID = "telegram-admin-dm";
const REFRESH_URL = "http://localhost:3000/api/refresh";

function utc(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.getTime())) return "—";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function short(value: unknown, max = 140): string {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "—";
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

interface AlertedState {
  alerted?: Record<string, unknown>;
}

async function readAlerted(): Promise<Record<string, string>> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, "ops.data_health.state"))
    .limit(1);
  const raw = (row?.value ?? null) as AlertedState | null;
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object" && raw.alerted && typeof raw.alerted === "object") {
    for (const [kind, at] of Object.entries(raw.alerted)) {
      if (typeof at === "string") out[kind] = at;
    }
  }
  return out;
}

async function readStatusText(): Promise<string> {
  const [lastCompleted, lastFailed, lastAny, p3Last, nhMax, featMax, hsMax, p3Latest, alerted] =
    await Promise.all([
      db
        .select({ id: schedulerLogs.id, jobName: schedulerLogs.jobName, startedAt: schedulerLogs.startedAt, duration: schedulerLogs.duration })
        .from(schedulerLogs)
        .where(eq(schedulerLogs.status, "COMPLETED"))
        .orderBy(desc(schedulerLogs.startedAt))
        .limit(1),
      db
        .select({ id: schedulerLogs.id, jobName: schedulerLogs.jobName, startedAt: schedulerLogs.startedAt })
        .from(schedulerLogs)
        .where(eq(schedulerLogs.status, "FAILED"))
        .orderBy(desc(schedulerLogs.startedAt))
        .limit(1),
      db
        .select({ id: schedulerLogs.id, jobName: schedulerLogs.jobName, status: schedulerLogs.status, startedAt: schedulerLogs.startedAt })
        .from(schedulerLogs)
        .where(eq(schedulerLogs.status, "STARTED"))
        .orderBy(desc(schedulerLogs.startedAt))
        .limit(1),
      db
        .select({ id: schedulerLogs.id, status: schedulerLogs.status, startedAt: schedulerLogs.startedAt, details: schedulerLogs.details })
        .from(schedulerLogs)
        .where(eq(schedulerLogs.jobName, "p3_execution_loop"))
        .orderBy(desc(schedulerLogs.startedAt))
        .limit(1),
      db.select({ value: sql<string | null>`max(${narrativeHealth.date})` }).from(narrativeHealth),
      db.select({ value: sql<string | null>`max(${features.date})` }).from(features),
      db.select({ value: sql<string | null>`max(${healthScores.date})` }).from(healthScores),
      db
        .select({ windowEnd: p3NarrativeIntelligence.windowEnd })
        .from(p3NarrativeIntelligence)
        .where(eq(p3NarrativeIntelligence.availabilityState, "VALID"))
        .orderBy(desc(p3NarrativeIntelligence.windowEnd))
        .limit(1),
      readAlerted(),
    ]);

  const completed = lastCompleted[0];
  const failed = lastFailed[0];
  const running = lastAny[0];
  const p3 = p3Last[0];
  const p3Details = (p3?.details ?? {}) as { failed?: unknown; windowEnd?: unknown };
  const p3Window = p3Latest[0]?.windowEnd
    ? new Date(p3Latest[0].windowEnd).toISOString().slice(0, 10)
    : "—";

  const lines = [
    "🩺 NarrativeHealth status",
    `Scheduler: COMPLETED gần nhất ${completed ? `${completed.jobName} #${completed.id} lúc ${utc(completed.startedAt)} (${completed.duration ?? "—"}s)` : "—"}`,
    failed
      ? `FAILED gần nhất: ${failed.jobName} #${failed.id} lúc ${utc(failed.startedAt)}`
      : "FAILED gần nhất: không có",
    running
      ? `Đang chạy: ${running.jobName} #${running.id} từ ${utc(running.startedAt)}`
      : "Đang chạy: không có",
    `Dữ liệu: narrative_health ${nhMax[0]?.value ?? "—"} · features ${featMax[0]?.value ?? "—"} · health_scores ${hsMax[0]?.value ?? "—"}`,
    `P3: artifact VALID mới nhất ${p3Window}; lượt gần nhất ${p3 ? `#${p3.id} ${p3.status} lúc ${utc(p3.startedAt)} · failed=${String(p3Details.failed ?? "—")}` : "—"}`,
    `Cảnh báo đã gửi: p3-failed=${alerted["p3-failed"] ?? "chưa"} · data-gap=${alerted["data-gap"] ?? "chưa"} · p3-stale=${alerted["p3-stale"] ?? "chưa"}`,
  ];
  return lines.join("\n");
}

async function readP3Text(): Promise<string> {
  const [rows, p3Latest, alerted] = await Promise.all([
    db
      .select({
        id: schedulerLogs.id,
        status: schedulerLogs.status,
        startedAt: schedulerLogs.startedAt,
        duration: schedulerLogs.duration,
        recordsProcessed: schedulerLogs.recordsProcessed,
        details: schedulerLogs.details,
      })
      .from(schedulerLogs)
      .where(eq(schedulerLogs.jobName, "p3_execution_loop"))
      .orderBy(desc(schedulerLogs.startedAt))
      .limit(1),
    db
      .select({ windowEnd: p3NarrativeIntelligence.windowEnd })
      .from(p3NarrativeIntelligence)
      .where(eq(p3NarrativeIntelligence.availabilityState, "VALID"))
      .orderBy(desc(p3NarrativeIntelligence.windowEnd))
      .limit(1),
    readAlerted(),
  ]);

  const run = rows[0];
  if (!run) {
    return `🧬 P3: chưa có lượt chạy nào trong scheduler_logs.\nCảnh báo p3-failed gần nhất: ${alerted["p3-failed"] ?? "chưa"}`;
  }
  const details = (run.details ?? {}) as {
    failed?: unknown;
    windowEnd?: unknown;
    outcomes?: unknown;
  };
  const outcomes = Array.isArray(details.outcomes) ? (details.outcomes as Record<string, unknown>[]) : [];
  const failedOutcomes = outcomes.filter((o) => o.action === "failed");

  const lines = [
    `🧬 P3 gần nhất — #${run.id} ${run.status}`,
    `Lúc ${utc(run.startedAt)} · ${run.duration ?? "—"}s · records ${run.recordsProcessed ?? "—"} · cửa sổ ${short(details.windowEnd, 10)}`,
    `Failed: ${String(details.failed ?? failedOutcomes.length)}/${outcomes.length}`,
  ];
  for (const o of failedOutcomes.slice(0, 8)) {
    lines.push(`- ${short(o.narrativeName ?? `#${o.narrativeId}`, 40)}: ${short(o.error, 140)}`);
  }
  if (failedOutcomes.length > 8) lines.push(`… và ${failedOutcomes.length - 8} narrative khác.`);

  const latest = p3Latest[0]?.windowEnd;
  if (latest) {
    const [countRow] = await db
      .select({ n: sql<number>`count(*)` })
      .from(p3NarrativeIntelligence)
      .where(
        and(
          eq(p3NarrativeIntelligence.availabilityState, "VALID"),
          eq(p3NarrativeIntelligence.windowEnd, latest)
        )
      );
    lines.push(
      `Artifact VALID mới nhất: ${new Date(latest).toISOString().slice(0, 10)} · ${Number(countRow?.n ?? 0)} narrative VALID`,
    );
  } else {
    lines.push("Artifact VALID mới nhất: chưa có");
  }
  lines.push(`Cảnh báo p3-failed gần nhất: ${alerted["p3-failed"] ?? "chưa"}`);
  return lines.join("\n");
}

async function readLogsText(): Promise<string> {
  const rows = await db
    .select({
      id: schedulerLogs.id,
      jobName: schedulerLogs.jobName,
      status: schedulerLogs.status,
      startedAt: schedulerLogs.startedAt,
      duration: schedulerLogs.duration,
      errorMessage: schedulerLogs.errorMessage,
      details: schedulerLogs.details,
    })
    .from(schedulerLogs)
    .orderBy(desc(schedulerLogs.startedAt))
    .limit(5);

  if (rows.length === 0) return "📜 Chưa có scheduler_logs.";
  const lines = ["📜 5 lượt scheduler gần nhất"];
  for (const r of rows) {
    const details = (r.details ?? {}) as { failed?: unknown };
    const failed =
      r.jobName === "p3_execution_loop" && details.failed !== undefined
        ? ` · failed=${String(details.failed)}`
        : "";
    const err = r.errorMessage ? ` · lỗi: ${short(r.errorMessage, 100)}` : "";
    lines.push(
      `#${r.id} ${r.jobName} ${r.status} · ${utc(r.startedAt)} · ${r.duration ?? "—"}s${failed}${err}`
    );
  }
  return lines.join("\n");
}

async function startRefresh(): Promise<{ ok: boolean; message: string }> {
  const [active] = await db
    .select({ id: schedulerLogs.id, jobName: schedulerLogs.jobName, startedAt: schedulerLogs.startedAt })
    .from(schedulerLogs)
    .where(
      and(
        eq(schedulerLogs.status, "STARTED"),
        notLike(schedulerLogs.jobName, "%\\_trigger")
      )
    )
    .orderBy(desc(schedulerLogs.startedAt))
    .limit(1);

  if (active) {
    return {
      ok: false,
      message: `⏳ Đang có lượt chạy: ${active.jobName} (#${active.id}) từ ${utc(active.startedAt)}. Chờ xong rồi thử lại.`,
    };
  }

  const token = (process.env.SCHEDULER_REFRESH_TOKEN ?? "").trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["X-Scheduler-Token"] = token;

  // Không chờ pipeline (6–17 phút): webhook phải trả lời nhanh cho Telegram.
  void fetch(REFRESH_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jobName: "telegram_admin" }),
    signal: AbortSignal.timeout(30 * 60_000),
  })
    .then((res) => {
      console.info(`[TELEGRAM-ADMIN] refresh finished status=${res.status}`);
    })
    .catch((error) => {
      console.error(
        "[TELEGRAM-ADMIN] refresh request failed:",
        error instanceof Error ? error.message : error
      );
    });

  return {
    ok: true,
    message:
      "🔄 Đã gửi lệnh refresh (job telegram_admin). Pipeline chạy vài phút; xem kết quả bằng /logs hoặc /status.",
  };
}

export function createTelegramAdminDeps(): AdminBotDeps {
  return {
    status: readStatusText,
    p3: readP3Text,
    logs: readLogsText,
    tool: (name, args) => executeChatTool(name, args),
    ask: async (question) => {
      await ensureSession(ADMIN_CHAT_SESSION_ID, "telegram-admin");
      const result = await runChatTurn(ADMIN_CHAT_SESSION_ID, question);
      if ("error" in result) return `⚠️ ${result.error}`;
      return result.reply || "…không có phản hồi.";
    },
    startRefresh,
    reply: async (chatId, threadId, text, buttonRows) => {
      const chunks = splitTelegramText(text);
      let allOk = true;
      for (let i = 0; i < chunks.length; i += 1) {
        const ok = await sendTelegramMessage({
          chatId,
          ...(threadId > 0 ? { threadId } : {}),
          text: chunks[i],
          ...(buttonRows && i === chunks.length - 1 ? { buttonRows } : {}),
        });
        if (!ok) allOk = false;
      }
      return allOk;
    },
  };
}
