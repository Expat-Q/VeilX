import { NextRequest, NextResponse } from "next/server";
import { lookupTwitterUser, upgradeTwitterAvatarUrl } from "@/lib/twitter";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface CachedLookupEntry {
  profile: any;
  expiresAt: number;
}

const lookupMemoryCache = new Map<string, CachedLookupEntry>();

function getCachedProfile(handleKey: string): any | null {
  const entry = lookupMemoryCache.get(handleKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    lookupMemoryCache.delete(handleKey);
    return null;
  }
  return entry.profile;
}

function setCachedProfile(handleKey: string, profile: any) {
  const isResolved = Boolean(profile?.xUserId && !String(profile.xUserId).startsWith("unresolved:"));
  const ttlMs = isResolved ? 10 * 60 * 1000 : 2 * 60 * 1000;
  if (lookupMemoryCache.size > 500) {
    const firstKey = lookupMemoryCache.keys().next().value;
    if (firstKey) lookupMemoryCache.delete(firstKey);
  }
  lookupMemoryCache.set(handleKey, { profile, expiresAt: Date.now() + ttlMs });
}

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

  const cacheKey = cleanHandle.toLowerCase();
  const memProfile = getCachedProfile(cacheKey);
  if (memProfile) {
    return NextResponse.json({ success: true, profile: memProfile, user: memProfile, cached: true });
  }

  try {
    // 1. Check MongoDB cache first — return onboarded VeilX users immediately
    let cachedUser: any = null;
    try {
      await connectToDatabase();
      const escaped = cleanHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      cachedUser = await User.findOne({
        xUsername: { $regex: new RegExp(`^${escaped}$`, "i") },
      })
        .select("xUserId xUsername xDisplayName profileImageUrl bio followersCount followingCount")
        .lean();
    } catch {
      // Non-fatal
    }

    if (cachedUser?.xUserId) {
      const profile = {
        xUserId: cachedUser.xUserId,
        name: cachedUser.xDisplayName || cachedUser.xUsername,
        username: cachedUser.xUsername,
        bio: cachedUser.bio,
        profileImageUrl: upgradeTwitterAvatarUrl(cachedUser.profileImageUrl, cachedUser.xUsername || cleanHandle),
        isVerified: false,
        followersCount: cachedUser.followersCount,
        followingCount: cachedUser.followingCount,
      };
      setCachedProfile(cacheKey, profile);

      // Enrich missing bio/followers in the background without slowing down user search
      if (cachedUser.bio === undefined || typeof cachedUser.followersCount !== "number") {
        lookupTwitterUser(cleanHandle)
          .then((fresh) => {
            if (!fresh || String(fresh.xUserId).startsWith("unresolved:")) return;
            User.updateOne(
              { xUserId: cachedUser.xUserId },
              {
                $set: {
                  ...(fresh.bio ? { bio: fresh.bio } : {}),
                  ...(fresh.profileImageUrl ? { profileImageUrl: fresh.profileImageUrl } : {}),
                  ...(typeof fresh.followersCount === "number" ? { followersCount: fresh.followersCount } : {}),
                  ...(typeof fresh.followingCount === "number" ? { followingCount: fresh.followingCount } : {}),
                },
              }
            ).catch(() => {});
          })
          .catch(() => {});
      }

      return NextResponse.json({ success: true, profile, user: profile, cached: true });
    }

    const profile = await lookupTwitterUser(cleanHandle);
    if (profile) {
      setCachedProfile(cacheKey, profile);
    }

    return NextResponse.json({
      success: true,
      profile,
      user: profile,
    });
  } catch (error) {
    console.error("User lookup failed:", error);
    return NextResponse.json({ error: "User lookup failed" }, { status: 500 });
  }
}
