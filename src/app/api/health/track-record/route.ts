import { NextResponse } from "next/server";
import { preflightTrackRecordSchema } from "@/lib/db/preflight";
import { readTrackRecord } from "@/lib/backtest/track-record-read";
import {
  listSnapshotGaps,
  readSnapshotDayStatus,
  readSnapshotFreshness,
} from "@/lib/backtest/snapshot-store";
import { snapshotStaleFailDays } from "@/lib/backtest/snapshot";
import { checkSnapshotAnchor } from "@/lib/backtest/snapshot-anchor-health";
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

  await appendSchemaCheck(checks);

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
    // Cùng `status` cố định như nhánh đầy đủ: thiếu nó thì `jq '{status}'` in
    // `null` và người đọc tưởng route không trả trạng thái, trong khi đây lại
    // đúng là lúc cần biết nhất (không đọc được payload). `metricsVersion`
    // không có vì payload không dựng được.
    return NextResponse.json(
      { ok: false, status: "unhealthy", checks, generatedAt: new Date().toISOString() },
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
  checks.push({ id: "anchor", ...(await checkSnapshotAnchor()) });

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

async function appendSchemaCheck(checks: HealthCheck[]): Promise<void> {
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
      // Lỗ giữa chuỗi KHÔNG phải `fail`: không có chốt bù nên nó không bao giờ
      // tự hết, và một outage nhiều ngày sẽ biến health thành 503 vĩnh viễn —
      // uptime monitor sẽ bị mute và bỏ lỡ `fail` thật sau đó. Phát hiện
      // sửa/xoá dữ liệu thuộc về neo đã gửi ra ngoài: head của từng ngày đã
      // nằm trong log/tin nhắn neo, đối chiếu là thấy ngày nào biến mất.
      checks.push({
        id: "snapshot",
        status: "warn",
        detail: `Bản chụp ${snapshotDay}: payload khớp hash, head nối đúng (${status.entry.headHash.slice(0, 12)}…). Lỗ giữa chuỗi (không chốt bù được nên lỗ này vĩnh viễn):${missingDetail} Đối chiếu head của các ngày đó với bản đã neo ngoài (log/tin nhắn neo, verify-snapshot.mjs --anchor-file); không có bản neo cho ngày đó = coi như mất dữ liệu, ghi nhận sự cố.`,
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

  await appendSchemaCheck(checks);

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
