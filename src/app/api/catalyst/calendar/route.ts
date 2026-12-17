import { NextRequest, NextResponse } from "next/server";
import { getCatalystLimiter, rateLimitKey, rateLimitHeaders } from "@/lib/market/rate-limit";
import { readCatalystCalendar } from "@/lib/catalyst/calendar";

export const dynamic = "force-dynamic";

// GET /api/catalyst/calendar?days=14 — lịch sự kiện sắp tới (event_risks + catalyst_events).
export async function GET(request: NextRequest) {
  const rate = getCatalystLimiter().check(rateLimitKey(request.headers, "calendar"));
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: `Quá nhiều request. Thử lại sau ${rate.retryAfterSec}s.` },
      { status: 429, headers: rateLimitHeaders(rate) }
    );
  }

  const rawDays = new URL(request.url).searchParams.get("days");
  const parsed = rawDays ? Number(rawDays) : 14;
  const days = Number.isFinite(parsed) ? Math.min(60, Math.max(1, Math.round(parsed))) : 14;

  try {
    const data = await readCatalystCalendar({ days });
    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(rate) });
  } catch (error) {
    console.error(
      "[CATALYST-CALENDAR] Không đọc được lịch:",
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { success: false, error: "Chưa đọc được lịch catalyst (DB chưa sẵn sàng)." },
      { status: 503 }
    );
  }
}
