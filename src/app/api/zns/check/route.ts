import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import {
  getZnsRegistrationQuotes,
  normalizeZnsName,
  resolveZnsName,
} from "@/lib/zns";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`zns_check_${ip}`, { limit: 30, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many ZNS lookups. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const rawName = req.nextUrl.searchParams.get("name");
    const user = await getCurrentUser();
    const targetInput = rawName?.trim() || (user?.xUsername ? `${user.xUsername}.zec` : "");

    if (!targetInput) {
      return NextResponse.json(
        { error: "Name parameter is required (e.g., alice.zec)." },
        { status: 400 }
      );
    }

    const { label } = normalizeZnsName(targetInput);
    const resolved = await resolveZnsName(label);
    const { zecPriceUsd, quotes } = await getZnsRegistrationQuotes(label);
    const feeZec = quotes[0]?.feeZec || 0;
    const usdPrice = quotes[0]?.usdPrice || 0;

    let suggestions: string[] = [];
    if (!resolved.available) {
      const candidates = [`${label}_x`, `${label}x`, `${label}_veilx`];
      const checks = await Promise.allSettled(
        candidates.map((c) => resolveZnsName(c))
      );
      suggestions = checks
        .filter(
          (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof resolveZnsName>>> =>
            r.status === "fulfilled" && r.value.available
        )
        .map((r) => r.value.displayName);
    }

    return NextResponse.json({
      success: true,
      ...resolved,
      feeZec,
      usdPrice,
      zecPriceUsd,
      quotes,
      suggestions,
    });
  } catch (error: any) {
    const msg = error?.message || "Failed to check Zcash Name";
    const status = msg.includes("INVALID_ZNS_NAME") ? 400 : 502;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
