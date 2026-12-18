import { validateZcashAddressFull } from "@/lib/zcash-address";
import { buildZip321Uri } from "@/lib/wallet";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { getServerZecPrice } from "@/lib/server-price";

export type ZnsRegistrationTerm = "1y" | "2y" | "3y" | "forever";

export interface ZnsTermQuote {
  term: ZnsRegistrationTerm;
  label: string;
  yearsMultiplier: number;
  usdPrice: number;
  feeZec: number;
  bestValue?: boolean;
}

export const ZNS_RESOLVER_URL =
  process.env.ZNS_RESOLVER_URL || "https://main.zcashnames.com";

export interface ZnsStatusResult {
  synced: boolean;
  syncedHeight: number;
  viewingKey?: string;
  treasuryAddress?: string;
}

export interface ZnsResolveResult {
  found: boolean;
  available: boolean;
  label: string;
  displayName: string;
  address?: string;
  txid?: string;
  height?: number;
  lastAction?: string;
  expiresAt?: string;
}

/**
 * Normalizes a Zcash Name (e.g. "Alice.zcash", "alice.zec", or "alice") into
 * a canonical lowercase ASCII label and displayName.
 * Rejects mixed-script/homoglyph or invalid characters.
 */
export function normalizeZnsName(input: string): {
  label: string;
  displayName: string;
} {
  const cleaned = (input || "").trim().toLowerCase().replace(/^@/, "");
  const label = cleaned.replace(/\.(zcash|zec)$/i, "");
  if (!/^[a-z0-9_-]{1,64}$/.test(label)) {
    throw new Error(
      "INVALID_ZNS_NAME: Zcash names must use lowercase ASCII letters, numbers, underscores, or hyphens (1–64 chars)."
    );
  }
  return {
    label,
    displayName: `${label}.zec`,
  };
}

export function isZnsNameFormat(input: string): boolean {
  const trimmed = (input || "").trim().toLowerCase();
  return trimmed.endsWith(".zec") || trimmed.endsWith(".zcash");
}

/**
 * Official Zcash Names (.zec) USD yearly pricing schedule by character length.
 * Source: https://zcashnames.com/docs (Forever = 4x yearly rate).
 */
export function getZnsYearlyUsdPrice(label: string): number {
  const len = label.length;
  if (len <= 1) return 12480;
  if (len === 2) return 2720;
  if (len === 3) return 920;
  if (len === 4) return 472;
  if (len === 5) return 188;
  if (len === 6) return 112;
  if (len === 7) return 48;
  if (len === 8) return 32;
  if (len === 9) return 24;
  return 18;
}

export function getZnsTermMultiplier(term: ZnsRegistrationTerm): number {
  if (term === "2y") return 2;
  if (term === "3y") return 3;
  if (term === "forever") return 4;
  return 1;
}

export function normalizeZnsTerm(raw?: string): ZnsRegistrationTerm {
  const clean = (raw || "1y").trim().toLowerCase();
  if (clean === "2y" || clean === "2") return "2y";
  if (clean === "3y" || clean === "3") return "3y";
  if (clean === "forever" || clean === "4y") return "forever";
  return "1y";
}

/**
 * Computes live ZEC quotes for all 4 official registration terms (1y, 2y, 3y, Forever)
 * using the current ZEC/USD spot rate (+1% volatility buffer to prevent Mint underpayment).
 */
export async function getZnsRegistrationQuotes(label: string): Promise<{
  zecPriceUsd: number;
  quotes: ZnsTermQuote[];
}> {
  const priceData = await getServerZecPrice();
  const zecPriceUsd = priceData?.priceUsd && priceData.priceUsd > 0 ? priceData.priceUsd : 500;
  const yearlyUsd = getZnsYearlyUsdPrice(label);

  const terms: Array<{ term: ZnsRegistrationTerm; label: string; mult: number; bestValue?: boolean }> = [
    { term: "1y", label: "1 year", mult: 1 },
    { term: "2y", label: "2 years", mult: 2 },
    { term: "3y", label: "3 years", mult: 3 },
    { term: "forever", label: "Forever", mult: 4, bestValue: true },
  ];

  const quotes: ZnsTermQuote[] = terms.map((t) => {
    const usdPrice = yearlyUsd * t.mult;
    // Match Mint's 120-block lowest-rate protection with a small +0.5% ceiling rounded to 3-4 decimals
    const rawZec = (usdPrice / zecPriceUsd) * 1.005;
    const feeZec = Math.ceil(rawZec * 1000) / 1000;
    return {
      term: t.term,
      label: t.label,
      yearsMultiplier: t.mult,
      usdPrice,
      feeZec,
      bestValue: t.bestValue,
    };
  });

  return { zecPriceUsd, quotes };
}

/**
 * @deprecated Use getZnsRegistrationQuotes() for live USD-pegged production ZNS pricing.
 */
export function getZnsBetaRegistrationFeeZec(label: string): number {
  const yearlyUsd = getZnsYearlyUsdPrice(label);
  return Math.ceil((yearlyUsd / 640) * 1000) / 1000;
}

async function callZnsRpc<T = any>(
  method: string,
  params: any[] = []
): Promise<T> {
  const res = await fetch(ZNS_RESOLVER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`ZNS_RPC_HTTP_${res.status}: Resolver request failed.`);
  }

  const json = await res.json();
  if (json?.error) {
    throw new Error(
      `ZNS_RPC_ERROR: ${json.error.message || JSON.stringify(json.error)}`
    );
  }
  return json.result as T;
}

export async function getZnsStatus(): Promise<ZnsStatusResult> {
  const raw = await callZnsRpc<any>("status", []);
  return {
    synced: Boolean(raw?.synced),
    syncedHeight: Number(raw?.synced_height || 0),
    viewingKey: raw?.viewing_key,
    treasuryAddress: raw?.treasury_address,
  };
}

/**
 * Resolves a Zcash Name against the live ZNS JSON-RPC resolver.
 * Note: main.zcashnames.com expects the bare label without `.zcash`/`.zec`.
 */
export async function resolveZnsName(
  nameInput: string
): Promise<ZnsResolveResult> {
  const { label, displayName } = normalizeZnsName(nameInput);
  const raw = await callZnsRpc<any>("resolve", [label]);

  if (!raw || !raw.address) {
    return {
      found: false,
      available: true,
      label,
      displayName,
    };
  }

  const addrCheck = validateZcashAddressFull(raw.address);
  if (!addrCheck.isValid) {
    throw new Error(
      `ZNS_INVALID_ADDRESS: Resolved address for ${displayName} failed Zcash validation.`
    );
  }

  return {
    found: true,
    available: false,
    label,
    displayName,
    address: raw.address,
    txid: raw.txid,
    height: raw.height,
    lastAction: raw.last_action,
    expiresAt: raw.expires_at,
  };
}

export async function reverseLookupZns(address: string): Promise<ZnsResolveResult[]> {
  const raw = await callZnsRpc<any>("reverse_lookup", [address.trim()]);
  const items = Array.isArray(raw?.items) ? raw.items : [];
  return items.map((item: any) => ({
    found: true,
    available: false,
    label: item.name,
    displayName: `${item.name}.zec`,
    address: item.address,
    txid: item.txid,
    height: item.height,
    lastAction: item.last_action,
    expiresAt: item.expires_at,
  }));
}

/**
 * Builds a ZIP-321 registration URI for claiming an available ZNS name via an
 * external shielded Zcash wallet (Noir, ZODL, Edge, Zingo!, Cake).
 */
export async function buildZnsClaimUri(params: {
  name: string;
  recipientUa: string;
  term?: ZnsRegistrationTerm | string;
}): Promise<{
  uri: string;
  treasuryAddress: string;
  feeZec: number;
  usdPrice: number;
  term: ZnsRegistrationTerm;
  memo: string;
  displayName: string;
}> {
  const { label, displayName } = normalizeZnsName(params.name);
  const term = normalizeZnsTerm(params.term);
  const cleanUa = params.recipientUa.trim();
  const addrCheck = validateZcashAddressFull(cleanUa);
  if (!addrCheck.isValid || addrCheck.type !== "unified") {
    throw new Error(
      "ZNS_UA_REQUIRED: Zcash Names (.zec) require a valid Unified Address (u1... / zu1...) with a shielded receiver."
    );
  }

  const status = await getZnsStatus();
  if (!status.treasuryAddress) {
    throw new Error("ZNS_TREASURY_UNAVAILABLE: Could not retrieve ZNS treasury address.");
  }

  const { quotes } = await getZnsRegistrationQuotes(label);
  const selected = quotes.find((q) => q.term === term) || quotes[0];
  const feeZec = selected.feeZec;
  const usdPrice = selected.usdPrice;
  const memo = `ZNS:claim:${term}:${label}:${cleanUa}`;
  const uri = buildZip321Uri({
    address: status.treasuryAddress,
    amountZec: feeZec,
    memo,
  });

  return {
    uri,
    treasuryAddress: status.treasuryAddress,
    feeZec,
    usdPrice,
    term,
    memo,
    displayName,
  };
}

/**
 * Resolves the authenticated user's bound ZNS name live at payout time and
 * verifies that the name has not been transferred or sold since binding.
 */
export async function resolveUserBoundZnsPayoutAddress(
  xUserId: string
): Promise<{ address: string; znsName: string } | null> {
  await connectToDatabase();
  const dbUser = await User.findOne({ xUserId }).lean();
  if (!dbUser?.znsName) return null;

  const resolved = await resolveZnsName(dbUser.znsName);
  if (!resolved.found || !resolved.address) {
    throw new Error(
      `ZNS_RESOLUTION_FAILED: Bound name '${dbUser.znsName}' could not be resolved on ZNS.`
    );
  }

  const ownershipChanged =
    ((resolved.lastAction === "transfer" || resolved.lastAction === "buy") &&
      dbUser.znsLastTxid &&
      resolved.txid !== dbUser.znsLastTxid) ||
    Boolean(dbUser.znsBoundAddress && resolved.address !== dbUser.znsBoundAddress);

  if (ownershipChanged) {
    throw new Error(
      `ZNS_OWNERSHIP_CHANGED: '${dbUser.znsName}' was transferred, sold, or rebound on-chain. Please re-verify ownership or provide a shielded address.`
    );
  }

  if (resolved.expiresAt && new Date(resolved.expiresAt).getTime() < Date.now()) {
    throw new Error(
      `ZNS_EXPIRED: '${dbUser.znsName}' registration has expired. Please renew or provide a shielded address.`
    );
  }

  const addrCheck = validateZcashAddressFull(resolved.address);
  if (!addrCheck.isValid || addrCheck.type !== "unified") {
    throw new Error(
      `ZNS_INVALID_PAYOUT_ADDRESS: '${dbUser.znsName}' does not resolve to a valid shielded Unified Address.`
    );
  }

  return {
    address: resolved.address,
    znsName: dbUser.znsName,
  };
}
