/**
 * P3-MEMBERSHIP-BASELINE — tạo coverage + baseline snapshot cho các narrative
 * active chưa có trong `narrative_membership_coverage` (4 narrative thêm sau
 * baseline 2026-08-10). Snapshot chụp từ `coin_narratives` hiện tại, đúng
 * contract của `resolveP3Membership` (Case A/B: tái dùng baseline).
 *
 * Usage:
 *   npx tsx scripts/ensure-p3-membership-baselines.ts [--window=2026-12-17T00:00:00.000Z] [--dry-run]
 */

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../src/db";
import {
  coinNarratives,
  coins,
  narrativeMembershipCoverage,
  narrativeMembershipSnapshotMembers,
  narrativeMembershipSnapshots,
  narratives,
} from "../src/db/schema";
import { getBusinessDate } from "../src/lib/utils";

function argValue(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function digestMembers(members: readonly { coinId: number; isPrimary: boolean }[]): string {
  const sorted = members.slice().sort((a, b) => a.coinId - b.coinId);
  const items = sorted.map((member) => {
    const isPrimary = member.isPrimary ? "true" : "false";
    return `{"coinId": ${member.coinId}, "isPrimary": ${isPrimary}, "membershipState": "MEMBER"}`;
  });
  return createHash("sha256").update(`[${items.join(", ")}]`).digest("hex");
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  // window_end của kỳ P3 hiện tại (00:00 UTC của ngày chạy). Baseline chụp từ
  // coin_narratives hôm nay; ghi rõ captured_at thật trong provenance.
  const windowEnd = new Date(
    argValue("window", `${getBusinessDate()}T00:00:00.000Z`)
  );
  console.log(`[baseline] window_end=${windowEnd.toISOString()} dryRun=${dryRun}`);

  const activeNarratives = await db
    .select({ id: narratives.id, name: narratives.name })
    .from(narratives)
    .where(eq(narratives.isActive, true));
  const covered = await db
    .select({ narrativeId: narrativeMembershipCoverage.narrativeId })
    .from(narrativeMembershipCoverage);
  const coveredIds = new Set(covered.map((row) => row.narrativeId));
  const missing = activeNarratives.filter((n) => !coveredIds.has(n.id));
  if (missing.length === 0) {
    console.log("[baseline] all active narratives already have coverage");
    return;
  }

  const capturedAt = new Date();
  for (const narrative of missing) {
    const members = await db
      .select({ coinId: coinNarratives.coinId, isPrimary: coinNarratives.isPrimary })
      .from(coinNarratives)
      .innerJoin(coins, eq(coins.id, coinNarratives.coinId))
      .where(and(eq(coinNarratives.narrativeId, narrative.id), eq(coins.isActive, true)))
      .orderBy(coinNarratives.coinId);
    if (members.length === 0) {
      console.log(`[baseline] skip ${narrative.id} ${narrative.name}: no members`);
      continue;
    }
    const digest = digestMembers(members);
    console.log(
      `[baseline] narrative=${narrative.id} ${narrative.name} members=${members.length} digest=${digest.slice(0, 12)}…`
    );
    if (dryRun) continue;

    await db.transaction(async (tx) => {
      await tx.insert(narrativeMembershipCoverage).values({
        narrativeId: narrative.id,
        historyCoverageStart: windowEnd,
        source: "owner_verified_baseline",
        verifiedBy: "p3_membership_backfill_2026_12_17",
        provenance: {
          method: "current_coin_narratives_capture",
          captured_at: capturedAt.toISOString(),
          baseline_window_end: windowEnd.toISOString(),
          member_count: members.length,
          note: "Baseline created for narratives added after the 2026-08-10 baseline; membership captured from coin_narratives on 2026-12-17.",
        },
      });
      const [snapshot] = await tx
        .insert(narrativeMembershipSnapshots)
        .values({
          narrativeId: narrative.id,
          windowEnd,
          snapshotRevision: 1,
          membershipMode: "observed",
          membershipSource: "membership_event_ledger",
          memberCount: members.length,
          memberDigest: digest,
          capturedAt,
          provenance: {
            resolver: "resolveP3Membership",
            coverage_start: windowEnd.toISOString(),
            captured_at: capturedAt.toISOString(),
            event_count: 0,
            baseline: true,
            note: "Captured from current coin_narratives (backfill for narrative without prior coverage).",
          },
        })
        .returning({ id: narrativeMembershipSnapshots.id });
      await tx.insert(narrativeMembershipSnapshotMembers).values(
        members.map((member) => ({
          snapshotId: snapshot.id,
          coinId: member.coinId,
          isPrimary: member.isPrimary,
          membershipState: "MEMBER",
          sourceEventId: null,
          provenance: { source: "baseline_capture", captured_at: capturedAt.toISOString() },
        }))
      );
    });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("[baseline] FAILED:", error);
    process.exit(1);
  });
