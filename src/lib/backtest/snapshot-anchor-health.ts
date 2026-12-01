// SNAPSHOT-02-ANCHOR — check `anchor` của GET /api/health/track-record.
//
// Tách khỏi route để route chỉ còn việc gom check, và để "kênh alert nào đã
// cấu hình" chỉ có một nguồn sự thật: `describeAlertChannels()` của
// alert-delivery.service. Trước đây route tự đọc TELEGRAM_*/ALERT_WEBHOOK_URL/
// RESEND_* nên thêm một kênh ở service là health không biết.
//
// Không bao giờ ném lỗi: mọi bất thường thành một check `fail` có detail.

import { access, constants } from "node:fs/promises";
import { dirname } from "node:path";
import { describeAlertChannels } from "@/lib/services/alert-delivery.service";
import {
  readLatestSnapshotAnchorOutcome,
  snapshotAnchorEnabled,
  snapshotAnchorFile,
} from "./snapshot-anchor";

export type AnchorCheckStatus = "ok" | "warn" | "fail";

export interface AnchorCheck {
  status: AnchorCheckStatus;
  detail: string;
}

/** File neo ghi được không — chỉ kiểm quyền, không tạo file. */
async function anchorFileWriteError(file: string): Promise<string | null> {
  try {
    const exists = await access(file, constants.F_OK).then(
      () => true,
      () => false
    );
    await access(exists ? file : dirname(file), constants.W_OK);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function checkSnapshotAnchor(): Promise<AnchorCheck> {
  try {
    const anchorFile = snapshotAnchorFile();
    const channels = describeAlertChannels();
    const channelsConfigured = channels.names.length > 0;
    const partialChannel = channels.partial;

    if (!channelsConfigured && !anchorFile && !partialChannel) {
      return {
        status: "warn",
        detail:
          "Chưa cấu hình kênh neo (Telegram/Webhook/Resend) lẫn SNAPSHOT_ANCHOR_FILE — head chỉ còn trong log, không có bằng chứng ngoài DB.",
      };
    }
    if (!snapshotAnchorEnabled()) {
      return {
        status: "warn",
        detail: "Neo bị tắt bằng SNAPSHOT_ANCHOR_ENABLED=0 — head chỉ còn trong log.",
      };
    }
    if (partialChannel) {
      return {
        status: "fail",
        detail:
          "Cấu hình kênh neo không đầy đủ (thiếu token/chat id hoặc Resend from/to) — neo sẽ luôn trả 0.",
      };
    }
    if (anchorFile) {
      const fileError = await anchorFileWriteError(anchorFile);
      if (fileError) {
        return {
          status: "fail",
          detail: `SNAPSHOT_ANCHOR_FILE không ghi được (${anchorFile}): ${fileError}`,
        };
      }
    }

    const latest = readLatestSnapshotAnchorOutcome();
    if (latest === null) {
      return {
        status: "warn",
        detail: `Đã cấu hình neo nhưng chưa từng chốt/neo lần nào — chưa có bằng chứng gửi ra ngoài.${
          anchorFile ? ` (anchor file ${anchorFile})` : ""
        }`,
      };
    }

    // "Đã ra ngoài DB" = ít nhất một kênh nhận, hoặc anchor file đã ghi được.
    const anchoredOutsideDb = latest.delivered > 0 || latest.fileAnchor === "appended";
    const failed =
      latest.skipped !== "disabled" &&
      ((channelsConfigured && !anchoredOutsideDb) ||
        (!!anchorFile && latest.fileAnchor === "error"));

    if (failed) {
      const reasons: string[] = [];
      if (latest.skipped === "error") reasons.push("gửi kênh alert lỗi");
      if (channelsConfigured && latest.delivered <= 0) reasons.push("không kênh alert nào nhận");
      if (anchorFile && latest.fileAnchor === "error") reasons.push("ghi anchor file lỗi");
      return {
        status: "fail",
        detail: `Lần neo gần nhất thất bại (${reasons.join(", ") || "không rõ lý do"}) — head chưa có bằng chứng ngoài DB.`,
      };
    }
    if (latest.skipped === "disabled") {
      return {
        status: "warn",
        detail: "Neo bị tắt bằng SNAPSHOT_ANCHOR_ENABLED=0 — head chỉ còn trong log.",
      };
    }

    return {
      status: "ok",
      detail: anchorFile
        ? `Neo đã cấu hình: kênh ${channelsConfigured ? "alert" : "không có"}, anchor file ${anchorFile} (lần gần nhất: delivered ${latest.delivered}, file ${latest.fileAnchor ?? "n/a"}).`
        : `Neo đã cấu hình qua kênh alert (${channels.names.join(", ")}) (lần gần nhất: delivered ${latest.delivered}).`,
    };
  } catch (error) {
    return {
      status: "fail",
      detail: `Không kiểm tra được anchor: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
