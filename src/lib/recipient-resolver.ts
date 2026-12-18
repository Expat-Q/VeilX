import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { XProfileCache } from "@/models/XProfileCache";
import { isResolvedXUserId, lookupTwitterUser, upgradeTwitterAvatarUrl } from "@/lib/twitter";

export interface ResolvedXRecipient {
  xUserId: string;
  name: string;
  username: string;
  bio?: string;
  profileImageUrl: string;
  isVerified: boolean;
  followersCount?: number;
  followingCount?: number;
  znsName?: string;
  exists: boolean;
  cached?: boolean;
}

const memoryProfileCache = new Map<string, { data: ResolvedXRecipient; expiresAt: number }>();

function getMemoryCached(key: string): ResolvedXRecipient | null {
  const entry = memoryProfileCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryProfileCache.delete(key);
    return null;
  }
  return entry.data;
}

function setMemoryCached(key: string, data: ResolvedXRecipient) {
  const ttlMs = data.exists ? 10 * 60 * 1000 : 90 * 1000;
  if (memoryProfileCache.size > 500) {
    const oldest = memoryProfileCache.keys().next().value;
    if (oldest) memoryProfileCache.delete(oldest);
  }
  memoryProfileCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function persistCachedExternalProfile(profile: ResolvedXRecipient) {
  if (!profile.exists || !isResolvedXUserId(profile.xUserId)) return;
  const lower = profile.username.toLowerCase();
  XProfileCache.findOneAndUpdate(
    { xUsernameLower: lower },
    {
      $set: {
        xUserId: profile.xUserId,
        xUsername: profile.username,
        xUsernameLower: lower,
        xDisplayName: profile.name || profile.username,
        ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
        ...(profile.profileImageUrl ? { profileImageUrl: profile.profileImageUrl } : {}),
        isVerified: Boolean(profile.isVerified),
        ...(typeof profile.followersCount === "number" ? { followersCount: profile.followersCount } : {}),
        ...(typeof profile.followingCount === "number" ? { followingCount: profile.followingCount } : {}),
      },
    },
    { upsert: true }
  ).catch(() => {});
}

/**
 * Resolves an X handle through:
 * 1) In-memory TTL cache
 * 2) Onboarded VeilX `User` collection (exact numeric xUserId)
 * 3) Cached public `XProfileCache` (<24h)
 * 4) Live public X resolvers / API v2 (preserving exact 19-digit IDs & caching verified hits)
 */
export async function resolveXRecipient(usernameInput: string): Promise<ResolvedXRecipient | null> {
  const cleanHandle = (usernameInput || "").replace(/^@+/, "").trim();
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(cleanHandle)) {
    return null;
  }
  const cacheKey = cleanHandle.toLowerCase();

  const mem = getMemoryCached(cacheKey);
  if (mem) {
    return { ...mem, cached: true };
  }

  let dbUser: any = null;
  let dbCached: any = null;

  try {
    await connectToDatabase();
    const escaped = cleanHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const [u, c] = await Promise.all([
      User.findOne({ xUsername: { $regex: new RegExp(`^${escaped}$`, "i") } })
        .select("xUserId xUsername xDisplayName profileImageUrl bio followersCount followingCount znsName")
        .lean(),
      XProfileCache.findOne({ xUsernameLower: cacheKey }).lean(),
    ]);
    dbUser = u;
    dbCached = c;
  } catch {
    // Non-fatal: fall through to live resolver
  }

  if (dbUser?.xUserId && isResolvedXUserId(dbUser.xUserId)) {
    const resolved: ResolvedXRecipient = {
      xUserId: String(dbUser.xUserId),
      name: dbUser.xDisplayName || dbUser.xUsername,
      username: dbUser.xUsername,
      bio: dbUser.bio,
      profileImageUrl: upgradeTwitterAvatarUrl(dbUser.profileImageUrl, dbUser.xUsername || cleanHandle),
      isVerified: false,
      followersCount: dbUser.followersCount,
      followingCount: dbUser.followingCount,
      znsName: dbUser.znsName || undefined,
      exists: true,
      cached: true,
    };
    setMemoryCached(cacheKey, resolved);

    if (dbUser.bio === undefined || typeof dbUser.followersCount !== "number") {
      lookupTwitterUser(cleanHandle)
        .then((fresh) => {
          if (!fresh || !isResolvedXUserId(fresh.xUserId)) return;
          User.updateOne(
            { xUserId: dbUser.xUserId },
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
    return resolved;
  }

  const MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000;
  if (
    dbCached?.xUserId &&
    isResolvedXUserId(dbCached.xUserId) &&
    dbCached.updatedAt &&
    Date.now() - new Date(dbCached.updatedAt).getTime() < MAX_CACHE_AGE_MS
  ) {
    const resolved: ResolvedXRecipient = {
      xUserId: String(dbCached.xUserId),
      name: dbCached.xDisplayName || dbCached.xUsername,
      username: dbCached.xUsername,
      bio: dbCached.bio,
      profileImageUrl: upgradeTwitterAvatarUrl(dbCached.profileImageUrl, dbCached.xUsername),
      isVerified: Boolean(dbCached.isVerified),
      followersCount: dbCached.followersCount,
      followingCount: dbCached.followingCount,
      exists: true,
      cached: true,
    };
    setMemoryCached(cacheKey, resolved);
    return resolved;
  }

  const live = await lookupTwitterUser(cleanHandle);
  if (!live) return null;

  const isVerifiedReal = isResolvedXUserId(live.xUserId);
  const result: ResolvedXRecipient = {
    xUserId: String(live.xUserId),
    name: live.name,
    username: live.username,
    bio: live.bio,
    profileImageUrl: upgradeTwitterAvatarUrl(live.profileImageUrl, live.username || cleanHandle),
    isVerified: Boolean(live.isVerified),
    followersCount: live.followersCount,
    followingCount: live.followingCount,
    exists: isVerifiedReal,
    cached: false,
  };

  setMemoryCached(cacheKey, result);
  if (isVerifiedReal) {
    persistCachedExternalProfile(result);
  }
  return result;
}
