import { NextRequest, NextResponse } from "next/server";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

const RETIRED_RESPONSE = {
  success: false,
  error:
    "SIDESHIFT_RETIRED: Legacy SideShift cross-chain swaps have been retired. Cross-chain private payments are migrating to NEAR Confidential Intents.",
};

export async function POST(req: NextRequest) {
  const rl = await rateLimitDistributed(`swap_retired_${getClientIp(req)}`, {
    limit: 20,
    windowMs: 60000,
  });
  if (!rl.success) {
    return NextResponse.json(
      { error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
      { status: 429 }
    );
  }
  return NextResponse.json(RETIRED_RESPONSE, { status: 410 });
}
