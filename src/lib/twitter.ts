import crypto from "crypto";

const TWITTER_CLIENT_ID = process.env.TWITTER_CLIENT_ID || "demo_client_id";
const TWITTER_CLIENT_SECRET = process.env.TWITTER_CLIENT_SECRET || "";
const RENDER_DEFAULT_CALLBACK_URL = "https://veilxapp.xyz/api/auth/callback/twitter";
const RENDER_DEFAULT_APP_URL = "https://veilxapp.xyz";

export function getBaseAppUrl(req?: { headers: { get: (name: string) => string | null } }): string {
  const allowedHosts = new Set<string>(["veilxapp.xyz", "www.veilxapp.xyz"]);
  for (const envUrl of [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
  ]) {
    if (!envUrl) continue;
    try {
      allowedHosts.add(new URL(envUrl).host.toLowerCase());
    } catch {
      // ignore malformed env URL
    }
  }

  if (req) {
    const rawHost = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").trim().toLowerCase();
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(rawHost)) {
      return `http://${rawHost}`;
    }
    if (rawHost && allowedHosts.has(rawHost)) {
      return `https://${rawHost}`;
    }
  }

  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  }

  return RENDER_DEFAULT_APP_URL;
}

export function getEffectiveTwitterCallbackUrl(customCallback?: string): string {
  if (customCallback) return customCallback;
  if (process.env.TWITTER_CALLBACK_URL) {
    return process.env.TWITTER_CALLBACK_URL;
  }
  return RENDER_DEFAULT_CALLBACK_URL;
}

export function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  return { codeVerifier, codeChallenge };
}

export function getTwitterAuthUrl(state: string, codeChallenge: string, customCallback?: string) {
  const callbackUrl = getEffectiveTwitterCallbackUrl(customCallback);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: TWITTER_CLIENT_ID,
    redirect_uri: callbackUrl,
    scope: "tweet.read users.read offline.access",
    state: state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return `https://twitter.com/i/oauth2/authorize?${params.toString()}`;
}

export async function exchangeCodeForToken(code: string, codeVerifier: string, customCallback?: string) {
  const callbackUrl = getEffectiveTwitterCallbackUrl(customCallback);
  const params = new URLSearchParams({
    code: code,
    grant_type: "authorization_code",
    client_id: TWITTER_CLIENT_ID,
    redirect_uri: callbackUrl,
    code_verifier: codeVerifier,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };

  if (TWITTER_CLIENT_SECRET) {
    const basicAuth = Buffer.from(`${TWITTER_CLIENT_ID}:${TWITTER_CLIENT_SECRET}`).toString("base64");
    headers["Authorization"] = `Basic ${basicAuth}`;
  }

  const res = await fetch("https://api.twitter.com/2/oauth2/token", {
    method: "POST",
    headers,
    body: params.toString(),
  });

  if (!res.ok) {
    const errorData = await res.text();
    throw new Error(`Failed to exchange code for token: ${errorData}`);
  }

  return res.json();
}

export async function getTwitterMe(accessToken: string) {
  const res = await fetch(
    "https://api.twitter.com/2/users/me?user.fields=profile_image_url,name,username,description,verified,public_metrics",
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!res.ok) {
    throw new Error("Failed to fetch Twitter user profile");
  }

  const json = await res.json();
  return json.data;
}

export function upgradeTwitterAvatarUrl(url?: string | null, handle?: string): string {
  const cleanHandle = (handle || "").replace(/^@+/, "").trim();
  if (url && typeof url === "string" && url.trim()) {
    const trimmed = url.trim();
    if (trimmed.includes("unavatar.io") && !trimmed.includes("fallback=")) {
      return `${trimmed}${trimmed.includes("?") ? "&" : "?"}fallback=false`;
    }
    return trimmed.replace("_normal.", "_400x400.");
  }
  return cleanHandle ? `https://unavatar.io/x/${cleanHandle}?fallback=false` : "";
}

// Short cooldown timestamp when X API v2 returns 402/429 so searches don't stall on depleted credits
let twitterApiV2CooldownUntil = 0;

function parseJsonPreservingIds(rawText: string): any {
  // Quote 15+ digit unquoted "id" numbers before JSON.parse so IEEE 754 floats don't round the last digits
  const safeJson = rawText.replace(/"id"\s*:\s*(\d{15,})/g, '"id":"$1"');
  return JSON.parse(safeJson);
}

export function isResolvedXUserId(id?: string | null): boolean {
  return Boolean(id && /^\d+$/.test(String(id).trim()));
}

function parseVxOrFxUser(data: any, cleanHandle: string) {
  if (!data || typeof data !== "object") return null;
  // VxTwitter shape: top-level { id, name, screen_name, description, followers_count, following_count, profile_image_url }
  if (data.screen_name || data.profile_image_url || data.id) {
    const idStr = data.id_str || data.id;
    return {
      xUserId: idStr ? String(idStr) : `unresolved:${cleanHandle}`,
      name: data.name || cleanHandle,
      username: data.screen_name || cleanHandle,
      bio: data.description || undefined,
      profileImageUrl: upgradeTwitterAvatarUrl(data.profile_image_url, data.screen_name || cleanHandle),
      isVerified: Boolean(data.verified),
      followersCount: typeof data.followers_count === "number" ? data.followers_count : undefined,
      followingCount: typeof data.following_count === "number" ? data.following_count : undefined,
    };
  }
  // FxTwitter shape: { code: 200, user: { id, name, screen_name, description, avatar_url, followers, following } }
  if (data.code === 200 && data.user) {
    const u = data.user;
    const idStr = u.id_str || u.id;
    return {
      xUserId: idStr ? String(idStr) : `unresolved:${cleanHandle}`,
      name: u.name || cleanHandle,
      username: u.screen_name || cleanHandle,
      bio: u.description || undefined,
      profileImageUrl: upgradeTwitterAvatarUrl(u.avatar_url, u.screen_name || cleanHandle),
      isVerified: Boolean(u.verification?.verified),
      followersCount: typeof u.followers === "number" ? u.followers : undefined,
      followingCount: typeof u.following === "number" ? u.following : undefined,
    };
  }
  return null;
}

export async function lookupTwitterUser(username: string) {
  const cleanHandle = (username || "").replace(/^@+/, "").trim();
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(cleanHandle)) {
    return null;
  }
  const encodedHandle = encodeURIComponent(cleanHandle);

  // 1. Primary: Query FxTwitter & VxTwitter concurrently with tight timeouts (preserving 19-digit IDs)
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    Accept: "application/json",
  };

  try {
    const publicProfile = await Promise.any([
      fetch(`https://api.fxtwitter.com/${encodedHandle}`, {
        headers,
        signal: AbortSignal.timeout(2200),
      }).then(async (res) => {
        if (!res.ok) throw new Error(`fx_http_${res.status}`);
        const parsed = parseVxOrFxUser(parseJsonPreservingIds(await res.text()), cleanHandle);
        if (!parsed || !isResolvedXUserId(parsed.xUserId)) throw new Error("fx_empty");
        return parsed;
      }),
      fetch(`https://api.vxtwitter.com/${encodedHandle}`, {
        headers,
        signal: AbortSignal.timeout(2200),
      }).then(async (res) => {
        if (!res.ok) throw new Error(`vx_http_${res.status}`);
        const parsed = parseVxOrFxUser(parseJsonPreservingIds(await res.text()), cleanHandle);
        if (!parsed || !isResolvedXUserId(parsed.xUserId)) throw new Error("vx_empty");
        return parsed;
      }),
    ]);

    if (publicProfile) {
      return publicProfile;
    }
  } catch {
    // Public resolvers failed or timed out; try official X API v2 if active
  }

  // 2. Secondary: If Twitter Bearer token is configured and not in credit/rate cooldown, query official X API v2
  const bearerToken = process.env.TWITTER_BEARER_TOKEN;
  if (bearerToken && Date.now() >= twitterApiV2CooldownUntil) {
    try {
      const cleanToken = decodeURIComponent(bearerToken.trim());
      const res = await fetch(
        `https://api.twitter.com/2/users/by/username/${encodedHandle}?user.fields=profile_image_url,description,name,verified,public_metrics`,
        {
          headers: {
            Authorization: `Bearer ${cleanToken}`,
          },
          signal: AbortSignal.timeout(2500),
        }
      );

      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          return {
            xUserId: json.data.id,
            name: json.data.name || cleanHandle,
            username: json.data.username || cleanHandle,
            bio: json.data.description || undefined,
            profileImageUrl: upgradeTwitterAvatarUrl(json.data.profile_image_url, json.data.username || cleanHandle),
            isVerified: json.data.verified ?? false,
            followersCount: json.data.public_metrics?.followers_count,
            followingCount: json.data.public_metrics?.following_count,
          };
        }
      } else if (res.status === 402 || res.status === 429) {
        twitterApiV2CooldownUntil = Date.now() + 5 * 60 * 1000;
      }
    } catch (e) {
      console.warn("Twitter API v2 lookup error:", e);
    }
  }

  // 3. Fallback: Clean avatar & handle resolver (never synthesize fake numeric IDs — SEC-01)
  return {
    xUserId: `unresolved:${cleanHandle}`,
    name: cleanHandle.charAt(0).toUpperCase() + cleanHandle.slice(1),
    username: cleanHandle,
    bio: undefined,
    profileImageUrl: `https://unavatar.io/x/${cleanHandle}?fallback=false`,
    isVerified: false,
    followersCount: undefined,
    followingCount: undefined,
  };
}
