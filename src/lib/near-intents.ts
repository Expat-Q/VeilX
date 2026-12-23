/**
 * NEAR Confidential Intents (1Click API) Integration for VeilX
 * Supports BNB Smart Chain (USDT, USDC, BNB), Base, Arbitrum, and Ethereum -> Native ZEC.
 *
 * Security & Precision Guarantees:
 * - Uses exact BigInt string scaling (safe for 18-decimal BSC USDT/USDC).
 * - Filters out `(DEPRECATED)` tokens from live `/v0/tokens` discovery.
 * - Enforces `$5 USD` minimum cross-chain tip server-side.
 * - Supports configurable `NEAR_INTENTS_APP_FEE_BPS` (default 75 bps = 0.75%).
 */

import { SupportedSwapToken, SUPPORTED_SWAP_TOKENS, MIN_CROSS_CHAIN_USD } from "@/types/swap";

const ONECLICK_BASE_URL = (
  process.env.NEAR_INTENTS_API_URL || "https://1click.chaindefuser.com"
).replace(/\/+$/, "");

export const NEAR_ZEC_ASSET_ID = "nep141:zec.omft.near";

export interface NearTokenInfo {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price?: number;
  contractAddress?: string;
}

export interface NearQuoteResult {
  depositAddress: string;
  amountIn: string;
  amountInFormatted: string;
  amountInUsd: number;
  amountOut: string;
  amountOutFormatted: string;
  amountOutZec: number;
  minAmountOut: string;
  minAmountOutZec: number;
  minAmountOutZats: number;
  amountOutUsd: number;
  deadline: string;
  timeEstimateSeconds: number;
  signature?: string;
  confidential: boolean;
  appFeeBps: number;
}

export interface NearIntentStatusResult {
  status: string;
  mappedStatus:
    | "WAITING_DEPOSIT"
    | "DETECTED"
    | "CONVERTING"
    | "SETTLED"
    | "REFUNDED"
    | "FAILED"
    | "EXPIRED";
  depositTxHash?: string;
  destinationZecTxid?: string;
  amountOutFormatted?: string;
  raw?: any;
}

export function getNearAppFeeBps(): number {
  const raw = process.env.NEAR_INTENTS_APP_FEE_BPS;
  if (raw === undefined || raw === "") return 75;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) return 75;
  return parsed;
}

export function getNearFeeRecipient(): string | undefined {
  const val = (process.env.NEAR_INTENTS_FEE_RECIPIENT || "").trim();
  if (!val) return undefined;
  // NEAR Intents requires lowercase hex for EVM-format recipients
  return val.startsWith("0x") || val.startsWith("0X") ? val.toLowerCase() : val;
}

function getOneClickHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const apiKey = (process.env.NEAR_INTENTS_API_KEY || "").trim();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

/**
 * Exact decimal string -> base units string (no JS floating-point overflow for 18-decimal BSC tokens)
 */
export function decimalToUnitsString(amount: string | number, decimals: number): string {
  const str = typeof amount === "number" ? amount.toFixed(Math.min(decimals, 12)) : String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid numeric amount: ${amount}`);
  }
  const [whole, frac = ""] = str.split(".");
  const paddedFrac = frac.slice(0, decimals).padEnd(decimals, "0");
  const combined = `${whole}${paddedFrac}`.replace(/^0+/, "") || "0";
  return combined;
}

let cachedTokens: { fetchedAt: number; tokens: NearTokenInfo[] } | null = null;
const TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;

export async function fetchOneClickTokens(): Promise<NearTokenInfo[]> {
  if (cachedTokens && Date.now() - cachedTokens.fetchedAt < TOKEN_CACHE_TTL_MS) {
    return cachedTokens.tokens;
  }

  const res = await fetch(`${ONECLICK_BASE_URL}/v0/tokens`, {
    method: "GET",
    headers: getOneClickHeaders(),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`1Click /v0/tokens failed (${res.status})`);
  }

  const rawList: any[] = await res.json();
  const cleaned: NearTokenInfo[] = (Array.isArray(rawList) ? rawList : [])
    .filter((t) => {
      const sym = String(t?.symbol || "");
      const id = String(t?.assetId || "");
      return id && !sym.toUpperCase().includes("DEPRECATED") && !id.toUpperCase().includes("DEPRECATED");
    })
    .map((t) => ({
      assetId: String(t.assetId),
      decimals: Number(t.decimals ?? 18),
      blockchain: String(t.blockchain || "").toLowerCase(),
      symbol: String(t.symbol || "").toUpperCase(),
      price: typeof t.price === "number" ? t.price : parseFloat(t.price || "0") || undefined,
      contractAddress: t.contractAddress ? String(t.contractAddress) : undefined,
    }));

  cachedTokens = { fetchedAt: Date.now(), tokens: cleaned };
  return cleaned;
}

export async function resolveTokenMetadata(tokenId: string): Promise<{
  token: SupportedSwapToken;
  liveAssetId: string;
  liveDecimals: number;
  liveUsdPrice?: number;
}> {
  const token = SUPPORTED_SWAP_TOKENS.find((t) => t.id === tokenId);
  if (!token) {
    throw new Error(`Unsupported cross-chain token: ${tokenId}`);
  }

  try {
    const liveTokens = await fetchOneClickTokens();
    const match =
      liveTokens.find((lt) => lt.assetId.toLowerCase() === token.nearAssetId.toLowerCase()) ||
      liveTokens.find(
        (lt) =>
          lt.blockchain === token.network &&
          lt.symbol === token.symbol &&
          (!token.contractAddress ||
            !lt.contractAddress ||
            lt.contractAddress.toLowerCase() === token.contractAddress.toLowerCase())
      );

    if (match) {
      return {
        token,
        liveAssetId: match.assetId,
        liveDecimals: match.decimals,
        liveUsdPrice: match.price,
      };
    }
  } catch (err) {
    console.warn("[near-intents] Live token lookup fallback to static map:", err);
  }

  return {
    token,
    liveAssetId: token.nearAssetId,
    liveDecimals: token.decimals,
    liveUsdPrice: token.symbol === "USDT" || token.symbol === "USDC" ? 1 : undefined,
  };
}

/**
 * Request a 1Click Confidential Intent quote (EVM -> Native ZEC transparent escrow address).
 * When `dry` is true, returns pricing & timing without creating a deposit address.
 */
export async function requestNearConfidentialQuote(params: {
  tokenId: string;
  amountInput: string | number;
  recipientZecAddress: string;
  refundEvmAddress: string;
  dry?: boolean;
  slippageBps?: number;
}): Promise<NearQuoteResult & { token: SupportedSwapToken; liveDecimals: number }> {
  const {
    tokenId,
    amountInput,
    recipientZecAddress,
    refundEvmAddress,
    dry = false,
    slippageBps = 100,
  } = params;

  const { token, liveAssetId, liveDecimals, liveUsdPrice } = await resolveTokenMetadata(tokenId);
  const numericInput = typeof amountInput === "number" ? amountInput : parseFloat(String(amountInput));
  if (!Number.isFinite(numericInput) || numericInput <= 0) {
    throw new Error("Enter a valid payment amount.");
  }

  // Quick pre-flight $5 USD minimum check when price is known
  if (liveUsdPrice && numericInput * liveUsdPrice < MIN_CROSS_CHAIN_USD - 0.01) {
    throw new Error(`Minimum cross-chain tip is $${MIN_CROSS_CHAIN_USD} USD.`);
  }

  const amountUnits = decimalToUnitsString(amountInput, liveDecimals);
  const deadline = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const appFeeBps = getNearAppFeeBps();
  const feeRecipient = getNearFeeRecipient();

  const buildPayload = (includeConfidential: boolean) => {
    const payload: Record<string, any> = {
      dry,
      swapType: "EXACT_INPUT",
      slippageTolerance: slippageBps,
      originAsset: liveAssetId,
      depositType: "ORIGIN_CHAIN",
      destinationAsset: NEAR_ZEC_ASSET_ID,
      amount: amountUnits,
      refundTo: refundEvmAddress,
      refundType: "ORIGIN_CHAIN",
      recipient: recipientZecAddress,
      recipientType: "DESTINATION_CHAIN",
      deadline,
    };

    if (includeConfidential) {
      payload.confidentiality = "basic";
    }

    if (appFeeBps > 0 && feeRecipient) {
      payload.appFees = [{ recipient: feeRecipient, fee: appFeeBps }];
    }

    return payload;
  };

  let confidential = true;
  let res = await fetch(`${ONECLICK_BASE_URL}/v0/quote`, {
    method: "POST",
    headers: getOneClickHeaders(),
    body: JSON.stringify(buildPayload(true)),
    cache: "no-store",
  });

  // If the 1Click API key is not yet provisioned for `confidentiality: "basic"` (401/403/400),
  // gracefully retry standard 1Click execution while flagging `confidential: false` honestly.
  if (!res.ok && (res.status === 400 || res.status === 401 || res.status === 403)) {
    const errText = await res.text().catch(() => "");
    if (errText.toLowerCase().includes("confidential") || res.status === 401 || res.status === 403) {
      confidential = false;
      res = await fetch(`${ONECLICK_BASE_URL}/v0/quote`, {
        method: "POST",
        headers: getOneClickHeaders(),
        body: JSON.stringify(buildPayload(false)),
        cache: "no-store",
      });
    } else {
      throw new Error(`NEAR Intents quote failed (${res.status}): ${errText.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`NEAR Intents quote failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const q = data?.quote;
  if (!q) {
    throw new Error("NEAR Intents returned an empty quote response.");
  }

  const amountInUsd = parseFloat(q.amountInUsd || "0") || 0;
  if (amountInUsd > 0 && amountInUsd < MIN_CROSS_CHAIN_USD - 0.05) {
    throw new Error(`Minimum cross-chain tip is $${MIN_CROSS_CHAIN_USD} USD.`);
  }

  const amountOutZec = parseFloat(q.amountOutFormatted || "0") || Number(BigInt(q.amountOut || "0")) / 1e8;
  const minAmountOutZats = Number(BigInt(q.minAmountOut || q.amountOut || "0"));
  const minAmountOutZec = minAmountOutZats / 1e8;

  if (!dry && (!q.depositAddress || typeof q.depositAddress !== "string")) {
    throw new Error("NEAR Intents quote did not return a deposit address.");
  }

  return {
    token,
    liveDecimals,
    depositAddress: q.depositAddress || "",
    amountIn: String(q.amountIn || amountUnits),
    amountInFormatted: String(q.amountInFormatted || amountInput),
    amountInUsd,
    amountOut: String(q.amountOut || "0"),
    amountOutFormatted: String(q.amountOutFormatted || amountOutZec.toFixed(6)),
    amountOutZec,
    minAmountOut: String(q.minAmountOut || q.amountOut || "0"),
    minAmountOutZec,
    minAmountOutZats,
    amountOutUsd: parseFloat(q.amountOutUsd || "0") || 0,
    deadline: String(q.deadline || deadline),
    timeEstimateSeconds: Number(q.timeEstimate || 60),
    signature: typeof data?.signature === "string" ? data.signature : undefined,
    confidential,
    appFeeBps: appFeeBps > 0 && feeRecipient ? appFeeBps : 0,
  };
}

/**
 * Request an EXACT_OUTPUT 1Click Confidential Intent quote for Payment Requests & PayLink Invoices.
 * NEAR Intents calculates the exact EVM token amount required to deliver `targetZecAmount` into escrow.
 */
export async function requestNearExactOutputQuote(params: {
  tokenId: string;
  targetZecAmount: number;
  recipientZecAddress: string;
  refundEvmAddress: string;
  dry?: boolean;
  slippageBps?: number;
}): Promise<NearQuoteResult & { token: SupportedSwapToken; liveDecimals: number }> {
  const {
    tokenId,
    targetZecAmount,
    recipientZecAddress,
    refundEvmAddress,
    dry = false,
    slippageBps = 100,
  } = params;

  if (!Number.isFinite(targetZecAmount) || targetZecAmount <= 0) {
    throw new Error("Invalid target ZEC amount for invoice/request.");
  }

  const { token, liveAssetId, liveDecimals } = await resolveTokenMetadata(tokenId);
  const targetZats = String(Math.round(targetZecAmount * 1e8));
  const deadline = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const appFeeBps = getNearAppFeeBps();
  const feeRecipient = getNearFeeRecipient();

  const buildPayload = (includeConfidential: boolean) => {
    const payload: Record<string, any> = {
      dry,
      swapType: "EXACT_OUTPUT",
      slippageTolerance: slippageBps,
      originAsset: liveAssetId,
      depositType: "ORIGIN_CHAIN",
      destinationAsset: NEAR_ZEC_ASSET_ID,
      amount: targetZats,
      refundTo: refundEvmAddress,
      refundType: "ORIGIN_CHAIN",
      recipient: recipientZecAddress,
      recipientType: "DESTINATION_CHAIN",
      deadline,
    };

    if (includeConfidential) {
      payload.confidentiality = "basic";
    }
    if (appFeeBps > 0 && feeRecipient) {
      payload.appFees = [{ recipient: feeRecipient, fee: appFeeBps }];
    }
    return payload;
  };

  let confidential = true;
  let res = await fetch(`${ONECLICK_BASE_URL}/v0/quote`, {
    method: "POST",
    headers: getOneClickHeaders(),
    body: JSON.stringify(buildPayload(true)),
    cache: "no-store",
  });

  if (!res.ok && (res.status === 400 || res.status === 401 || res.status === 403)) {
    const errText = await res.text().catch(() => "");
    if (errText.toLowerCase().includes("confidential") || res.status === 401 || res.status === 403) {
      confidential = false;
      res = await fetch(`${ONECLICK_BASE_URL}/v0/quote`, {
        method: "POST",
        headers: getOneClickHeaders(),
        body: JSON.stringify(buildPayload(false)),
        cache: "no-store",
      });
    } else {
      throw new Error(`NEAR Intents exact-output quote failed (${res.status}): ${errText.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`NEAR Intents exact-output quote failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const q = data?.quote;
  if (!q) {
    throw new Error("NEAR Intents returned an empty exact-output quote.");
  }

  const amountInUsd = parseFloat(q.amountInUsd || "0") || 0;
  const amountOutZec = parseFloat(q.amountOutFormatted || "0") || targetZecAmount;
  const minAmountOutZats = Number(BigInt(q.minAmountOut || q.amountOut || targetZats));
  const minAmountOutZec = minAmountOutZats / 1e8;

  if (!dry && (!q.depositAddress || typeof q.depositAddress !== "string")) {
    throw new Error("NEAR Intents quote did not return a deposit address.");
  }

  return {
    token,
    liveDecimals,
    depositAddress: q.depositAddress || "",
    amountIn: String(q.amountIn || "0"),
    amountInFormatted: String(q.amountInFormatted || "0"),
    amountInUsd,
    amountOut: String(q.amountOut || targetZats),
    amountOutFormatted: String(q.amountOutFormatted || amountOutZec.toFixed(6)),
    amountOutZec,
    minAmountOut: String(q.minAmountOut || q.amountOut || targetZats),
    minAmountOutZec,
    minAmountOutZats,
    amountOutUsd: parseFloat(q.amountOutUsd || "0") || 0,
    deadline: String(q.deadline || deadline),
    timeEstimateSeconds: Number(q.timeEstimate || 60),
    signature: typeof data?.signature === "string" ? data.signature : undefined,
    confidential,
    appFeeBps: appFeeBps > 0 && feeRecipient ? appFeeBps : 0,
  };
}

/**
 * Notify 1Click of a submitted source-chain tx hash to accelerate solver pickup
 */
export async function submitNearDepositHint(depositAddress: string, txHash: string): Promise<void> {
  try {
    await fetch(`${ONECLICK_BASE_URL}/v0/deposit/submit`, {
      method: "POST",
      headers: getOneClickHeaders(),
      body: JSON.stringify({ depositAddress, txHash }),
      cache: "no-store",
    });
  } catch (err) {
    console.warn("[near-intents] /v0/deposit/submit hint failed (non-fatal):", err);
  }
}

/**
 * Poll 1Click execution status by depositAddress
 */
export async function getNearIntentStatus(depositAddress: string): Promise<NearIntentStatusResult> {
  const res = await fetch(
    `${ONECLICK_BASE_URL}/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`,
    {
      method: "GET",
      headers: getOneClickHeaders(),
      cache: "no-store",
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`1Click /v0/status failed (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = await res.json();
  const status = String(data?.status || "PENDING_DEPOSIT").toUpperCase();
  const swapDetails = data?.swapDetails || {};

  let mappedStatus: NearIntentStatusResult["mappedStatus"] = "WAITING_DEPOSIT";
  if (status === "PENDING_DEPOSIT") mappedStatus = "WAITING_DEPOSIT";
  else if (status === "KNOWN_DEPOSIT_TX") mappedStatus = "DETECTED";
  else if (status === "PROCESSING" || status === "INCOMPLETE_DEPOSIT") mappedStatus = "CONVERTING";
  else if (status === "SUCCESS") mappedStatus = "SETTLED";
  else if (status === "REFUNDED") mappedStatus = "REFUNDED";
  else if (status === "FAILED") mappedStatus = "FAILED";

  const originHashes = Array.isArray(swapDetails.originChainTxHashes)
    ? swapDetails.originChainTxHashes
    : [];
  const destHashes = Array.isArray(swapDetails.destinationChainTxHashes)
    ? swapDetails.destinationChainTxHashes
    : [];

  const extractHash = (entry: any): string | undefined => {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry.hash === "string") return entry.hash;
    return undefined;
  };

  return {
    status,
    mappedStatus,
    depositTxHash: extractHash(originHashes[0]),
    destinationZecTxid: extractHash(destHashes[0]),
    amountOutFormatted: swapDetails.amountOutFormatted,
    raw: data,
  };
}
