import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { XProfileCache } from "@/models/XProfileCache";
import { upgradeTwitterAvatarUrl } from "@/lib/twitter";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Fast prefix/substring recipient search across onboarded VeilX users and cached X profiles.
 * Matches display name, X username, or bound .zec name in <50ms.
 */
export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await rateLimitDistributed(`user_suggest_${ip}`, { limit: 90, windowMs: 60000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: `RATE_LIMIT_EXCEEDED: Too many requests. Retry in ${rl.resetSeconds}s.` },
      { status: 429 }
    );
  }

  const rawQ = (req.nextUrl.searchParams.get("q") || "").trim();
  const cleanQ = rawQ.replace(/^@+/, "").trim();
  if (cleanQ.length < 1 || cleanQ.length > 40) {
    return NextResponse.json({ success: true, suggestions: [] });
  }

  try {
    await connectToDatabase();
    const escaped = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const containsRegex = new RegExp(escaped, "i");
    const prefixRegex = new RegExp(`^${escaped}`, "i");

    const [users, cached] = await Promise.all([
      User.find({
        $or: [
          { xUsername: containsRegex },
          { xDisplayName: containsRegex },
          { znsName: containsRegex },
        ],
      })
        .select("xUserId xUsername xDisplayName profileImageUrl bio followersCount followingCount znsName")
        .limit(10)
        .lean(),
      XProfileCache.find({
        $or: [
          { xUsernameLower: containsRegex },
          { xUsername: containsRegex },
          { xDisplayName: containsRegex },
        ],
      })
        .select("xUserId xUsername xDisplayName profileImageUrl bio isVerified followersCount followingCount")
        .limit(10)
        .lean(),
    ]);

    const byHandle = new Map<string, any>();

    for (const u of users) {
      if (!u?.xUsername || !u?.xUserId) continue;
      const key = String(u.xUsername).toLowerCase();
      byHandle.set(key, {
        xUserId: String(u.xUserId),
        name: u.xDisplayName || u.xUsername,
        username: u.xUsername,
        bio: u.bio || undefined,
        profileImageUrl: upgradeTwitterAvatarUrl(u.profileImageUrl, u.xUsername),
        isVerified: false,
        followersCount: typeof u.followersCount === "number" ? u.followersCount : undefined,
        followingCount: typeof u.followingCount === "number" ? u.followingCount : undefined,
        znsName: u.znsName || undefined,
        exists: true,
      });
    }

    for (const c of cached) {
      if (!c?.xUsername || !c?.xUserId) continue;
      const key = String(c.xUsername).toLowerCase();
      if (byHandle.has(key)) continue;
      byHandle.set(key, {
        xUserId: String(c.xUserId),
        name: c.xDisplayName || c.xUsername,
        username: c.xUsername,
        bio: c.bio || undefined,
        profileImageUrl: upgradeTwitterAvatarUrl(c.profileImageUrl, c.xUsername),
        isVerified: Boolean(c.isVerified),
        followersCount: typeof c.followersCount === "number" ? c.followersCount : undefined,
        followingCount: typeof c.followingCount === "number" ? c.followingCount : undefined,
        exists: true,
      });
    }

    const suggestions = Array.from(byHandle.values())
      .sort((a, b) => {
        const aExact = a.username.toLowerCase() === cleanQ.toLowerCase() ? 0 : 1;
        const bExact = b.username.toLowerCase() === cleanQ.toLowerCase() ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        const aPref = prefixRegex.test(a.username) || prefixRegex.test(a.name) ? 0 : 1;
        const bPref = prefixRegex.test(b.username) || prefixRegex.test(b.name) ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        return (b.followersCount || 0) - (a.followersCount || 0);
      })
      .slice(0, 8);

    return NextResponse.json({ success: true, suggestions });
  } catch (error) {
    console.error("User suggest error:", error);
    return NextResponse.json({ success: true, suggestions: [] });
  }
}
