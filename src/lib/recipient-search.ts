export interface SearchableAccount {
  xUserId: string;
  name: string;
  username: string;
  bio?: string;
  followersCount?: number;
  followingCount?: number;
  profileImageUrl?: string;
  isVerified?: boolean;
  znsName?: string;
}

export function isVerifiedAccountId(id?: string | null): boolean {
  return Boolean(id && /^\d+$/.test(String(id).trim()));
}

/**
 * Normalizes a profile payload from `/api/users/suggest` or `/api/users/lookup`
 * and returns null if it does not resolve to an actual existing X/VeilX account.
 */
export function normalizeVerifiedProfile(user: any): SearchableAccount | null {
  if (!user || user.exists === false || !isVerifiedAccountId(user.xUserId)) {
    return null;
  }
  const username = String(user.username || "").replace(/^@+/, "").trim();
  if (!username) return null;

  return {
    xUserId: String(user.xUserId),
    name: user.name || username,
    username,
    bio: user.bio || undefined,
    followersCount: typeof user.followersCount === "number" ? user.followersCount : undefined,
    followingCount: typeof user.followingCount === "number" ? user.followingCount : undefined,
    profileImageUrl: user.profileImageUrl || `https://unavatar.io/x/${username}?fallback=false`,
    isVerified: Boolean(user.isVerified),
    znsName: user.znsName || undefined,
  };
}

/**
 * Deduplicates accounts by lowercase handle, preferring newer/verified entries.
 */
export function mergeUniqueAccounts(...groups: SearchableAccount[][]): SearchableAccount[] {
  const map = new Map<string, SearchableAccount>();
  for (const group of groups) {
    for (const acc of group) {
      if (!isVerifiedAccountId(acc?.xUserId)) continue;
      const key = acc.username.toLowerCase();
      if (!map.has(key)) {
        map.set(key, acc);
      }
    }
  }
  return Array.from(map.values());
}

/**
 * Queries fast MongoDB name/username suggestions first, and only runs exact external
 * handle lookup when the input is a single valid @handle not already matched in DB.
 */
export async function fetchRecipientSuggestions(
  queryRaw: string,
  signal: AbortSignal
): Promise<SearchableAccount[]> {
  const cleanQ = queryRaw.replace(/^@+/, "").trim();
  if (!cleanQ) return [];

  const suggestRes = await fetch(`/api/users/suggest?q=${encodeURIComponent(cleanQ)}`, {
    signal,
  });
  const suggestData = await suggestRes.json().catch(() => ({}));
  const dbMatches: SearchableAccount[] = Array.isArray(suggestData?.suggestions)
    ? suggestData.suggestions
        .map(normalizeVerifiedProfile)
        .filter((x: SearchableAccount | null): x is SearchableAccount => Boolean(x))
    : [];

  const isValidSingleHandle = /^[a-zA-Z0-9_]{3,15}$/.test(cleanQ);
  const hasExactHandleInDb = dbMatches.some(
    (m) => m.username.toLowerCase() === cleanQ.toLowerCase()
  );

  if (!isValidSingleHandle || hasExactHandleInDb) {
    return dbMatches;
  }

  try {
    const lookupRes = await fetch(`/api/users/lookup?username=${encodeURIComponent(cleanQ)}`, {
      signal,
    });
    const lookupData = await lookupRes.json().catch(() => ({}));
    const live = normalizeVerifiedProfile(lookupData?.profile || lookupData?.user);
    if (live && lookupData?.exists !== false) {
      return mergeUniqueAccounts([live], dbMatches);
    }
  } catch (err: any) {
    if (err?.name === "AbortError") throw err;
  }

  return dbMatches;
}

/**
 * Resolves an explicit search submission (Search button or Enter key) to a single
 * verified account. Returns null if no real account exists for that name or handle.
 */
export async function resolveSubmittedRecipient(
  queryRaw: string
): Promise<SearchableAccount | null> {
  const clean = queryRaw.replace(/^@+/, "").trim();
  if (!clean) return null;

  if (/^[a-zA-Z0-9_]{1,15}$/.test(clean)) {
    const res = await fetch(`/api/users/lookup?username=${encodeURIComponent(clean)}`);
    const data = await res.json().catch(() => ({}));
    const exact = normalizeVerifiedProfile(data?.profile || data?.user);
    if (exact && data?.exists !== false) {
      return exact;
    }
  }

  // Fallback for display-name searches (e.g. "Zooko Wilcox") when user presses Search
  const suggestRes = await fetch(`/api/users/suggest?q=${encodeURIComponent(clean)}`);
  const suggestData = await suggestRes.json().catch(() => ({}));
  const list: SearchableAccount[] = Array.isArray(suggestData?.suggestions)
    ? suggestData.suggestions
        .map(normalizeVerifiedProfile)
        .filter((x: SearchableAccount | null): x is SearchableAccount => Boolean(x))
    : [];

  return list.length === 1 ? list[0] : null;
}
