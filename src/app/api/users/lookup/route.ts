import { NextRequest, NextResponse } from "next/server";
import { resolveXRecipient } from "@/lib/recipient-resolver";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await rateLimitDistributed(`user_lookup_${ip}`, { limit: 45, windowMs: 60000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: `RATE_LIMIT_EXCEEDED: Too many lookups. Retry in ${rl.resetSeconds}s.` },
      { status: 429 }
    );
  }

  const username = req.nextUrl.searchParams.get("username");
  const cleanHandle = (username || "").replace(/^@+/, "").trim();
  if (!cleanHandle || !/^[a-zA-Z0-9_]{1,15}$/.test(cleanHandle)) {
    return NextResponse.json(
      { error: "Valid X username is required (1-15 alphanumeric/underscore characters)." },
      { status: 400 }
    );
  }

  try {
    const profile = await resolveXRecipient(cleanHandle);
    if (!profile) {
      return NextResponse.json(
        { success: false, exists: false, error: `X account @${cleanHandle} was not found.` },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      exists: profile.exists,
      cached: Boolean(profile.cached),
      profile,
      user: profile,
    });
  } catch (error) {
    console.error("User lookup failed:", error);
    return NextResponse.json({ error: "User lookup failed" }, { status: 500 });
  }
}
