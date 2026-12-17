import { NextResponse } from "next/server";
import { isProductionAppEnv } from "./runtime-guard";

/**
 * DEBUG-GATE: diagnostic / one-off / seed endpoints stay reachable only
 * outside production. On production they return 404 so the surface does not
 * exist even for a logged-in admin. Returns null when the handler may run.
 */
export function nonProductionBlocked(): NextResponse | null {
  if (!isProductionAppEnv(process.env.APP_ENV)) return null;
  return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
}
