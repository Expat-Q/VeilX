import { NextRequest, NextResponse } from "next/server";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

export async function GET(req: NextRequest) {
  const rl = await rateLimitDistributed(`swap_status_retired_${getClientIp(req)}`, {
    limit: 30,
    windowMs: 60000,
  });
  if (!rl.success) {
    return NextResponse.json(
      { error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
      { status: 429 }
    );
  }
  return NextResponse.json(
    {
      success: false,
      error:
        "SIDESHIFT_RETIRED: Legacy SideShift swap status polling has been retired in favor of NEAR Confidential Intents.",
    },
    { status: 410 }
  );
}
