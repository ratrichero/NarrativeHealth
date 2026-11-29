import { NextResponse } from "next/server";
import { preflightTrackRecordSchema } from "@/lib/db/preflight";
import { readTrackRecord } from "@/lib/backtest/track-record-read";
import {
  listSnapshotGaps,
  readSnapshotDayStatus,
  readSnapshotFreshness,
} from "@/lib/backtest/snapshot-store";
import { snapshotStaleFailDays } from "@/lib/backtest/snapshot";
import { readLatestSnapshotAnchorOutcome } from "@/lib/backtest/snapshot-anchor";
import { access, constants } from "node:fs/promises";
import { dirname } from "node:path";
import { getBusinessDate, getYesterdayBusinessDate } from "@/lib/utils";

export const dynamic = "force-dynamic";

type CheckStatus = "ok" | "warn" | "fail";

interface HealthCheck {
  id: string;
  status: CheckStatus;
  detail: string;
}

export async function GET(request?: Request) {
  if (isProbeRequest(request)) {
    return handleProbe();
  }

  const checks: HealthCheck[] = [];

  const schema = await preflightTrackRecordSchema();
  checks.push({
    id: "schema",
    status: schema.ok ? "ok" : "fail",
    detail: schema.ok
      ? "Đủ cột cho code hiện tại."
      : `${schema.action ?? "Thiếu cột."}${
          schema.missing.length
            ? ` Thiếu: ${schema.missing.map((m) => `${m.table}.${m.column}`).join(", ")}`
            : ""
        }`,
  });

  let payload: Awaited<ReturnType<typeof readTrackRecord>>["payload"] | null = null;
  let readError: string | null = null;
  try {
    payload = (await readTrackRecord()).payload;
  } catch (error) {
    readError = error instanceof Error ? error.message : String(error);
  }

  if (!payload) {
    checks.push({
      id: "read",
      status: "fail",
      detail: `Không dựng được payload: ${readError ?? "unknown"}`,
    });
    return NextResponse.json(
      { ok: false, checks, generatedAt: new Date().toISOString() },
      { status: 503 }
    );
  }

  checks.push({
    id: "read",
    status: "ok",
    detail: `Đọc ${payload.summary.totals.picks} pick đã chốt.`,
  });

  checks.push({
    id: "freshness",
    status: payload.freshness.stale ? "warn" : "ok",
    detail: payload.freshness.stale
      ? `Dữ liệu không còn cập nhật (${payload.freshness.reason}); pick mới nhất cách hôm nay ${payload.freshness.pickAgeDays ?? "?"} ngày.`
      : "Dữ liệu còn cập nhật.",
  });

  checks.push({
    id: "live-since",
    status:
      payload.split.liveSinceSource === "invalid-env"
        ? "fail"
        : payload.split.liveSinceSource === "derived"
          ? "warn"
          : "ok",
    detail:
      payload.split.liveSinceSource === "invalid-env"
        ? "LIVE_SINCE có nhưng sai định dạng YYYY-MM-DD — mốc live đang bị suy ra."
        : payload.split.liveSinceSource === "derived"
          ? `LIVE_SINCE chưa đặt; mốc live suy từ pick forward sớm nhất (${payload.split.liveSince ?? "—"}).`
          : `Mốc live: ${payload.split.liveSince ?? "chưa có"}.`,
  });

  checks.push({
    id: "origin",
    status: payload.split.originSignal ? "warn" : "ok",
    detail: payload.split.originSignal
      ? `Mọi pick đã chốt đều backfill trong ngưỡng lag (${payload.split.originSignal.withinGracePicks} pick) — pipeline có thể luôn chậm một ngày.`
      : "Origin có ít nhất một pick forward hoặc có backfill thật.",
  });

  const today = getBusinessDate();
  const overdue =
    payload.settlement.pendingPicks > 0 &&
    payload.settlement.nextSettlementAt != null &&
    payload.settlement.nextSettlementAt < today;
  checks.push({
    id: "settlement",
    status: overdue ? "warn" : "ok",
    detail:
      payload.settlement.pendingPicks === 0
        ? "Không còn pick chờ chốt."
        : overdue
          ? `${payload.settlement.pendingPicks} pick chờ, hạn chốt sớm nhất ${payload.settlement.nextSettlementAt} đã qua.`
          : `${payload.settlement.pendingPicks} pick chờ, chốt từ ${payload.settlement.nextSettlementAt ?? "—"}.`,
  });

  checks.push({
    id: "window",
    status: payload.meta.window.capped ? "warn" : "ok",
    detail: payload.meta.window.capped
      ? `Lịch sử bị cắt ở ${payload.meta.window.limit} dòng; phần forward đọc riêng nên không bị cắt.`
      : `Đọc đủ ${payload.meta.window.rowsRead} dòng.`,
  });

  await appendSnapshotChecks(checks);

  // SNAPSHOT-02-ANCHOR
  try {
    const anchorFile = process.env.SNAPSHOT_ANCHOR_FILE?.trim() || null;
    const anchorEnabledRaw = process.env.SNAPSHOT_ANCHOR_ENABLED;
    const anchorEnabled =
      anchorEnabledRaw == null || anchorEnabledRaw.trim() === ""
        ? true
        : !["0", "false", "off", "no"].includes(anchorEnabledRaw.trim().toLowerCase());

    const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
    const telegramChat = process.env.TELEGRAM_CHAT_ID;
    const webhookUrl = process.env.ALERT_WEBHOOK_URL;
    const resendKey = process.env.RESEND_API_KEY;
    const resendFrom = process.env.ALERT_EMAIL_FROM;
    const resendTo = process.env.ALERT_EMAIL_TO;

    const telegramConfigured = !!telegramToken && !!telegramChat;
    const webhookConfigured = !!webhookUrl;
    const emailConfigured = !!resendKey && !!resendFrom && !!resendTo;
    const channelsConfigured = telegramConfigured || webhookConfigured || emailConfigured;
    const partialChannel =
      ((!!telegramToken || !!telegramChat) && !telegramConfigured) ||
      ((!!resendKey || !!resendFrom || !!resendTo) && !emailConfigured);

    const configured = channelsConfigured || !!anchorFile || partialChannel;

    let fileError: string | null = null;
    if (anchorFile) {
      let exists = true;
      try {
        await access(anchorFile, constants.F_OK);
      } catch {
        exists = false;
      }
      try {
        if (exists) {
          await access(anchorFile, constants.W_OK);
        } else {
          await access(dirname(anchorFile), constants.W_OK);
        }
      } catch (error) {
        fileError = error instanceof Error ? error.message : String(error);
      }
    }

    if (!configured) {
      checks.push({
        id: "anchor",
        status: "warn",
        detail:
          "Chưa cấu hình kênh neo (Telegram/Webhook/Resend) lẫn SNAPSHOT_ANCHOR_FILE — head chỉ còn trong log, không có bằng chứng ngoài DB.",
      });
    } else if (!anchorEnabled) {
      checks.push({
        id: "anchor",
        status: "warn",
        detail: "Neo bị tắt bằng SNAPSHOT_ANCHOR_ENABLED=0 — head chỉ còn trong log.",
      });
    } else if (partialChannel) {
      checks.push({
        id: "anchor",
        status: "fail",
        detail:
          "Cấu hình kênh neo không đầy đủ (thiếu token/chat id hoặc Resend from/to) — neo sẽ luôn trả 0.",
      });
    } else if (fileError) {
      checks.push({
        id: "anchor",
        status: "fail",
        detail: `SNAPSHOT_ANCHOR_FILE không ghi được (${anchorFile}): ${fileError}`,
      });
    } else {
      const latestAnchor = readLatestSnapshotAnchorOutcome();
      const failed =
        (channelsConfigured &&
          latestAnchor !== null &&
          (latestAnchor.outcome.delivered ?? 0) <= 0 &&
          latestAnchor.outcome.skipped !== "disabled" &&
          !(anchorFile && latestAnchor.outcome.fileAnchor === "appended")) ||
        (!!anchorFile && latestAnchor !== null && latestAnchor.outcome.fileAnchor === "error");

      if (latestAnchor === null) {
        checks.push({
          id: "anchor",
          status: "warn",
          detail: `Đã cấu hình neo nhưng chưa từng chốt/neo lần nào — chưa có bằng chứng gửi ra ngoài.${
            anchorFile ? ` (anchor file ${anchorFile})` : ""
          }`,
        });
      } else if (failed) {
        const reasons: string[] = [];
        if (latestAnchor.outcome.skipped === "error") reasons.push("gửi kênh alert lỗi");
        if (
          channelsConfigured &&
          (latestAnchor.outcome.delivered ?? 0) <= 0 &&
          latestAnchor.outcome.skipped !== "disabled"
        ) {
          reasons.push("không kênh alert nào nhận");
        }
        if (anchorFile && latestAnchor.outcome.fileAnchor === "error") {
          reasons.push("ghi anchor file lỗi");
        }
        checks.push({
          id: "anchor",
          status: "fail",
          detail: `Lần neo gần nhất thất bại (${reasons.join(", ") || "không rõ lý do"}) — head chưa có bằng chứng ngoài DB.`,
        });
      } else if (latestAnchor.outcome.skipped === "disabled") {
        checks.push({
          id: "anchor",
          status: "warn",
          detail: "Neo bị tắt bằng SNAPSHOT_ANCHOR_ENABLED=0 — head chỉ còn trong log.",
        });
      } else {
        checks.push({
          id: "anchor",
          status: "ok",
          detail: anchorFile
            ? `Neo đã cấu hình: kênh ${channelsConfigured ? "alert" : "không có"}, anchor file ${anchorFile} (lần gần nhất: delivered ${latestAnchor.outcome.delivered ?? 0}, file ${latestAnchor.outcome.fileAnchor ?? "n/a"}).`
            : `Neo đã cấu hình qua kênh alert (${[
                telegramConfigured ? "Telegram" : null,
                webhookConfigured ? "Webhook" : null,
                emailConfigured ? "Email" : null,
              ]
                .filter(Boolean)
                .join(", ")}) (lần gần nhất: delivered ${latestAnchor.outcome.delivered ?? 0}).`,
        });
      }
    }
  } catch (error) {
    checks.push({
      id: "anchor",
      status: "fail",
      detail: `Không kiểm tra được anchor: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  const ok = checks.every((check) => check.status !== "fail");
  return NextResponse.json(
    {
      ok,
      status: ok ? "healthy" : "unhealthy",
      checks,
      metricsVersion: payload.meta.metricsVersion,
      generatedAt: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 }
  );
}

async function appendSnapshotChecks(checks: HealthCheck[]): Promise<void> {
  const today = getBusinessDate();
  const snapshotDay = getYesterdayBusinessDate();

  try {
    const status = await readSnapshotDayStatus(snapshotDay);
    const gaps = await listSnapshotGaps({ today });
    const missing = gaps.missing;
    const tip = gaps.tip;
    const middleMissing = tip ? missing.filter((day) => day < tip) : [];
    const missingDetail =
      missing.length > 0
        ? ` ${missing.length} ngày đã đóng trong ${gaps.windowDays} ngày gần nhất KHÔNG có bản chụp (không chốt bù — số hiện tại không phải số của ngày đó): ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " (chỉ liệt kê 10 ngày gần nhất)" : ""}.`
        : "";

    if (!status.entry) {
      checks.push({
        id: "snapshot",
        status: "warn",
        detail: `Chưa có bản chụp cho ${snapshotDay} — job chốt trong /api/refresh có thể chưa chạy hoặc đang lỗi.${missingDetail}`,
      });
    } else if (status.payloadMatches === false) {
      checks.push({
        id: "snapshot",
        status: "fail",
        detail: `Bản chụp ${snapshotDay} KHÔNG khớp payload_hash đã công bố — payload trong DB đã bị sửa.`,
      });
    } else if (status.headLinked === false) {
      checks.push({
        id: "snapshot",
        status: "fail",
        detail: `Bản chụp ${snapshotDay}: head_hash không nối đúng neo của bản trước (${status.previousDay ?? "genesis"}) — head trong DB đã bị sửa.`,
      });
    } else if (middleMissing.length > 0) {
      checks.push({
        id: "snapshot",
        status: "fail",
        detail: `Bản chụp ${snapshotDay}: payload khớp hash, head nối đúng (${status.entry.headHash.slice(0, 12)}…). Lỗ giữa chuỗi: ${missingDetail.trim()} (chỉ xảy ra khi ai đó sửa/xoá DB)`,
      });
    } else if (missing.length > 0) {
      checks.push({
        id: "snapshot",
        status: "warn",
        detail: `Bản chụp ${snapshotDay}: payload khớp hash, head nối đúng (${status.entry.headHash.slice(0, 12)}…).${missingDetail}`,
      });
    } else {
      checks.push({
        id: "snapshot",
        status: "ok",
        detail: `Bản chụp ${snapshotDay}: payload khớp hash, head nối đúng (${status.entry.headHash.slice(0, 12)}…).`,
      });
    }
  } catch (error) {
    checks.push({
      id: "snapshot",
      status: "fail",
      detail: `Không đọc được bản chụp (đã chạy migration 0040 + 0041?): ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  try {
    const latest = await readSnapshotFreshness({ today });
    if (latest.stale) {
      const failDays = snapshotStaleFailDays();
      const dead = (latest.ageDays ?? 0) >= failDays;
      checks.push({
        id: "snapshot-freshness",
        status: dead ? "fail" : "warn",
        detail: `Bản chụp mới nhất là ${latest.tipDay}, trong khi ngày đã đóng gần nhất là ${latest.expectedDay} (${latest.ageDays} ngày, ngưỡng ${latest.maxAgeDays}${dead ? `, fail từ ${failDays} ngày` : ""}) — refresh/chốt ${dead ? "đã ngừng chạy" : "có thể đã ngừng chạy"}.`,
      });
    } else if (latest.tipDay === null) {
      checks.push({
        id: "snapshot-freshness",
        status: "ok",
        detail: "Chưa có bản chụp nào (deployment mới) — chưa có gì để đo độ trễ.",
      });
    } else {
      checks.push({
        id: "snapshot-freshness",
        status: "ok",
        detail: `Bản chụp mới nhất ${latest.tipDay}, cách ngày đã đóng gần nhất ${latest.ageDays} ngày (ngưỡng ${latest.maxAgeDays}).`,
      });
    }
  } catch (error) {
    checks.push({
      id: "snapshot-freshness",
      status: "warn",
      detail: `Không đo được độ trễ bản chụp: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function handleProbe(): Promise<NextResponse> {
  const checks: HealthCheck[] = [];

  const schema = await preflightTrackRecordSchema();
  checks.push({
    id: "schema",
    status: schema.ok ? "ok" : "fail",
    detail: schema.ok
      ? "Đủ cột cho code hiện tại."
      : `${schema.action ?? "Thiếu cột."}${
          schema.missing.length
            ? ` Thiếu: ${schema.missing.map((m) => `${m.table}.${m.column}`).join(", ")}`
            : ""
        }`,
  });

  await appendSnapshotChecks(checks);

  const ok = checks.every((check) => check.status !== "fail");
  return NextResponse.json(
    {
      ok,
      status: ok ? "healthy" : "unhealthy",
      checks,
      generatedAt: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 }
  );
}

function isProbeRequest(request?: Request): boolean {
  if (!request) return false;
  try {
    const params =
      (request as { nextUrl?: { searchParams?: URLSearchParams } }).nextUrl?.searchParams ??
      new URL(request.url).searchParams;
    if (params.has("probe")) {
      const value = params.get("probe");
      if (value === null || value === "" || value === "1" || value.toLowerCase() === "true") {
        return true;
      }
    }
    if (params.get("mode") === "probe") return true;
  } catch {
    // ignore
  }
  return false;
}
