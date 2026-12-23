import { NextRequest, NextResponse } from "next/server";
import { dispatchClusterAlerts } from "@/lib/market/alerts";
import type { ClusterEvent } from "@/lib/market/cluster-history";

export const dynamic = "force-dynamic";

export async function POST(_request: NextRequest) {
  const sampleEvent: ClusterEvent = {
    type: "new",
    at: new Date().toISOString(),
    side: "gainer",
    clusterId: "TEST_CLUSTER",
    label: "Test cluster",
    size: 5,
    leader: "TEST",
    avgChangePct: 6.2,
    direction: "up",
    members: ["TEST", "AAA", "BBB", "CCC", "DDD"],
  };
  const market = {
    gainers: 5,
    losers: 1,
    totalVolumeUsd: 1000000,
    btcChangePct: 1,
    btcPrice: 60000,
    universe: 32,
    breadthPct: 80,
    btcTrend: "up",
    regime: "risk-on",
  } as any;

  try {
    const inserted = await dispatchClusterAlerts([sampleEvent], market, { force: true });
    return NextResponse.json({ success: true, data: { dispatched: inserted } });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: reason }, { status: 500 });
  }
}