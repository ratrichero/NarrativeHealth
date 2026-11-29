import { NextResponse } from "next/server";
import { preflightTrackRecordSchema } from "@/lib/db/preflight";
import { readTrackRecord } from "@/lib/backtest/track-record-read";
import {
  listSnapshotGaps,
  readSnapshotDayStatus,
  readSnapshotFreshness,
} from "@/lib/backtest/snapshot-store";
import { snapshotStaleFailDays } from "@/lib/backtest/snapshot";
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

/**
 * HEALTH-TRACK-01 — healthcheck cho track record, đọc bằng máy.
 *
 * Trang công khai đã có banner cho người đọc; uptime monitor cần một chỗ trả
 * lời được "track record này còn sống không" mà không phải parse HTML. Các
 * trạng thái dưới đây đều là thứ đã từng âm thầm sai: schema thiếu cột sau
 * deploy sai thứ tự, LIVE_SINCE sai định dạng, origin không bao giờ live, pick
 * chờ chốt quá hạn, hoặc cửa sổ đọc bị cắt.
 *
 * 503 chỉ khi có `fail` (schema thiếu cột) — cảnh báo vẫn trả 200 để monitor
 * phân biệt "hỏng" với "cần xem".
 */
export async function GET(request?: Request) {
  // Chế độ probe rẻ: uptime monitor gọi thường xuyên. Chỉ kiểm schema +
  // snapshot + snapshot-freshness, bỏ qua việc dựng lại toàn bộ payload track
  // record (đắt). Bản đầy đủ vẫn là mặc định khi không có cờ probe.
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

  // SNAPSHOT-02: bản chụp phải được job trong /api/refresh chốt mỗi ngày. Kiểm
  // cả ba thứ: có bản chụp của ngày vừa đóng không, payload còn khớp
  // `payload_hash` không, và `head_hash` có nối đúng bản trước không (bắt được
  // sửa head mà băm payload không thấy). Thiếu bản chụp ở đuôi là `warn` — có
  // thể job chưa chạy hôm nay; lỗ giữa chuỗi (ngày thiếu < tip) là `fail` vì
  // chỉ xảy ra khi ai đó sửa/xoá DB; lệch hash là `fail` vì dữ liệu đã công bố
  // bị sửa.
  const snapshotDay = getYesterdayBusinessDate();
  try {
    const status = await readSnapshotDayStatus(snapshotDay);
    // Ngày đã đóng mà không có bản chụp: không còn chốt bù nên chúng thiếu vĩnh
    // viễn. Phải hiện ra ở đây, nếu không chúng mất âm thầm.
    const gaps = await listSnapshotGaps({ today: getBusinessDate() });
    const missing = gaps.missing;
    const tip = gaps.tip;
    // Lỗ giữa chuỗi: ngày đã đóng thiếu bản chụp mà đã có bản chụp mới hơn
    // (tip). Trễ ở đuôi (ngày thiếu sau tip) chỉ là job chưa chạy tới — warn;
    // lỗ giữa chỉ xảy ra khi ai đó sửa/xoá DB nên phải fail.
    const middleMissing = tip ? missing.filter((day) => day < tip) : [];
    const missingDetail =
      missing.length > 0
        ? ` ${missing.length} ngày đã đóng trong ${gaps.windowDays} ngày gần nhất KHÔNG có bản chụp (không chốt bù — số hiện tại không phải số của ngày đó): ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " (chỉ liệt kê 10 ngày gần nhất)" : ""}.`
        : "";
    if (!status.entry) {
      checks.push({
        id: "snapshot",
        status: "warn",
        detail: `Chưa có bản chụp cho ${snapshotDay} — job chốt trong /api/refresh có thể chưa chạy hoặc đang lỗi.${missingDetail}`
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
      // Lỗ giữa chuỗi: đã có bản chụp mới hơn nên ngày thiếu không phải "chưa
      // chạy job hôm nay" — chỉ xảy ra khi ai đó sửa/xoá DB. Phải fail (503)
      // để monitor không báo healthy cho lịch sử bị khoét lỗ.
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

  // WATCHDOG-SNAPSHOT: bản chụp mới nhất đã trễ bao nhiêu ngày. Check `snapshot`
  // ở trên chỉ nói về hôm qua và gap chỉ chạy trong lượt refresh — nếu cả
  // refresh chết thì không lượt nào tính gap. Phép đo này chỉ đọc một dòng nên
  // uptime monitor gọi được liên tục, và nó phải nói ra trước khi có người mở web.
  try {
    const latest = await readSnapshotFreshness({ today });
    if (latest.stale) {
      // `stale` (trễ hơn `maxAgeDays`) chỉ là warn: một lượt refresh trượt là
      // chuyện thường. Nhưng uptime monitor thường chỉ nhìn status code, nên
      // trễ tới ngưỡng fail phải trả 503 — nếu không, job chốt chết vẫn báo
      // "healthy" mãi và không ai biết.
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

  // SNAPSHOT-02-ANCHOR — `emitSnapshotAnchor` nuốt mọi lỗi và không bao giờ
  // chặn việc chốt, nên health phải nói ra được "head đã neo ra ngoài DB hay
  // chưa". Không cấu hình kênh nào lẫn anchor file = warn (tùy chọn, head còn
  // trong log); đã cấu hình mà ghi/gửi lỗi = fail để không báo healthy cho
  // hệ thống không có bằng chứng ngoài DB.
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
    const channelsConfigured =
      telegramConfigured || webhookConfigured || emailConfigured;
    const partialChannel =
      (!!telegramToken || !!telegramChat) && !telegramConfigured ||
      (!!resendKey || !!resendFrom || !!resendTo) && !emailConfigured;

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
      // Đọc kết quả neo gần nhất (nếu có) để phân biệt "kênh đã cấu hình
      // nhưng lần neo thất bại" với "chưa từng neo lần nào" (chưa chốt).
      const latestAnchor = readLatestAnchorOutcomeSafe();
      const channelFailed =
        channelsConfigured &&
        latestAnchor !== null &&
        (latestAnchor?.outcome?.delivered ?? 0) <= 0 &&
        latestAnchor?.outcome?.skipped !== "disabled" &&
        !(anchorFile && latestAnchor?.outcome?.fileAnchor === "appended");
      const fileFailed =
        !!anchorFile && latestAnchor !== null && latestAnchor?.outcome?.fileAnchor === "error";
      const disabled = latestAnchor?.outcome?.skipped === "disabled";

      if (latestAnchor === null) {
        checks.push({
          id: "anchor",
          status: "warn",
          detail: `Đã cấu hình neo nhưng chưa từng chốt/neo lần nào — chưa có bằng chứng gửi ra ngoài.${
            anchorFile ? ` (anchor file ${anchorFile})` : ""
          }`,
        });
      } else if (channelFailed || fileFailed) {
        const reasons: string[] = [];
        if (latestAnchor?.outcome?.skipped === "error") reasons.push("gửi kênh alert lỗi");
        if (
          channelsConfigured &&
          (latestAnchor?.outcome?.delivered ?? 0) <= 0 &&
          latestAnchor?.outcome?.skipped !== "disabled"
        ) {
          reasons.push("không kênh alert nào nhận");
        }
        if (anchorFile && latestAnchor?.outcome?.fileAnchor === "error") {
          reasons.push("ghi anchor file lỗi");
        }
        checks.push({
          id: "anchor",
          status: "fail",
          detail: `Lần neo gần nhất thất bại (${reasons.join(", ") || "không rõ lý do"}) — head chưa có bằng chứng ngoài DB.`,
        });
      } else if (disabled) {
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
            ? `Neo đã cấu hình: kênh ${channelsConfigured ? "alert" : "không có"}, anchor file ${anchorFile} (lần gần nhất: delivered ${latestAnchor?.outcome?.delivered ?? 0}, file ${latestAnchor?.outcome?.fileAnchor ?? "n/a"}).`
            : `Neo đã cấu hình qua kênh alert (${[
                telegramConfigured ? "Telegram" : null,
                webhookConfigured ? "Webhook" : null,
                emailConfigured ? "Email" : null,
              ]
                .filter(Boolean)
                .join(", ")}) (lần gần nhất: delivered ${latestAnchor?.outcome?.delivered ?? 0}).`,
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

function isProbeRequest(request?: Request): boolean {
  if (!request) return false;
  let probe = false;
  try {
    const params =
      (request as { nextUrl?: { searchParams?: URLSearchParams } }).nextUrl?.searchParams ??
      new URL(request.url).searchParams;
    const truthy = (key: string): boolean => {
      if (!params.has(key)) return false;
      const value = params.get(key);
      if (value === null || value.trim() === "") return true;
      return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
    };
    if (truthy("probe") || truthy("light") || truthy("quick")) probe = true;
    const mode = params.get("mode");
    if (mode && ["probe", "light", "cheap", "quick"].includes(mode.trim().toLowerCase())) {
      probe = true;
    }
    const full = params.get("full");
    if (full !== null && ["0", "false", "no", "off"].includes(full.trim().toLowerCase())) {
      probe = true;
    }
  } catch {
    // URL không parse được — dựa vào header bên dưới.
  }
  if (!probe) {
    const header = request.headers.get("x-health-probe") || request.headers.get("x-probe");
    if (header && !["0", "false", "no", "off"].includes(header.trim().toLowerCase())) {
      probe = true;
    }
  }
  return probe;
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
            ? ` Thiếu: ${schema.missing.map((m: { table: string; column: string }) => `${m.table}.${m.column}`).join(", ")}`
            : ""
        }`,
  });

  const today = getBusinessDate();
  const snapshotDay = getYesterdayBusinessDate();
  try {
    const status = await readSnapshotDayStatus(snapshotDay);
    const gaps = await listSnapshotGaps({ today });
    const missing = gaps.missing;
    const tip = gaps.tip;
    const middleMissing = tip ? missing.filter((day: string) => day < tip) : [];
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

function readLatestAnchorOutcomeSafe(): any {
  const names = [
    "readLatestSnapshotAnchorOutcome",
    "getLatestSnapshotAnchorOutcome",
    "readLastSnapshotAnchorOutcome",
    "getLastSnapshotAnchorOutcome",
    "readLatestAnchorOutcome",
    "getLatestAnchorOutcome",
    "readLastAnchorOutcome",
    "getLastAnchorOutcome",
    "readSnapshotAnchorOutcome",
    "getSnapshotAnchorOutcome",
  ];
  const mods = [];
  try {
    mods.push(require("@/lib/backtest/snapshot-anchor"));
  } catch {}
  try {
    mods.push(require("@/lib/backtest/snapshot-store"));
  } catch {}
  for (const mod of mods) {
    if (!mod) continue;
    for (const name of names) {
      const fn = mod[name];
      if (typeof fn === "function") {
        try {
          const value = fn();
          if (value !== undefined) return value;
        } catch {
          // ignore and try next
        }
      }
    }
  }
  return null;
}
