/**
 * Server-Only Paj Cash v2 API Client for VeilX
 * Live-verified 2026-12-22: POST /pub/v2/offramp with { chain: "ZCASH", mint: "ZEC", currency: "NGN" }
 * returns a shielded Zcash Unified Address (u1...) for direct NU8 escrow -> NGN bank settlement.
 *
 * SECURITY RULES:
 * - Server-only: NEVER import in client components or expose PAJ_API_KEY / PAJ_WEBHOOK_SECRET.
 * - Zero BVN/NIN/OTP persistence: KYC proxy is strictly stateless.
 * - Strict webhook HMAC-SHA256 verification over `${timestamp}.${rawBody}` with 300s replay window.
 */

import crypto from "crypto";

const PAJ_BASE_URL = (process.env.PAJ_API_BASE_URL || "https://api.paj.cash/pub/v2").replace(/\/+$/, "");

export interface PajBank {
  id: string;
  name: string;
  code: string;
  country: string;
  logo?: string;
}

export interface PajResolvedBank {
  accountName: string;
  accountNumber: string;
  bank: string;
  bankCode: string;
}

export interface PajZecOfframpResponse {
  id: string;
  address: string; // Shielded Zcash Unified Address (u1...)
  mint: string;
  chain: string;
  currency: string;
  amount: number;
  usdcAmount: number;
  fiatAmount: number;
  rate: number;
  fee: number;
  status: string;
  referenceId?: string;
  accountName: string;
  accountNumber: string;
  bank: string;
  createdAt?: string;
}

export function getPajBusinessFeeBps(): number {
  const raw = process.env.PAJ_BUSINESS_FEE_BPS;
  if (raw === undefined || raw === "") return 75;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) return 75;
  return parsed;
}

/**
 * Computes a safe `businessUSDCFee` in USD for Paj Cash v2.
 * Safety rule: If deposit USD value < businessUSDCFee, Paj marks the order ERROR.
 * We floor to $0 on micro-withdrawals (< $1 USD), use at least $0.01 once >= $1,
 * and cap strictly below 25% of deposit value.
 */
export function computePajBusinessUsdcFee(usdValue: number, feeBps = getPajBusinessFeeBps()): number {
  if (!Number.isFinite(usdValue) || usdValue < 1 || feeBps <= 0) return 0;
  const rawFee = (usdValue * feeBps) / 10000;
  const floored = Math.max(0.01, rawFee);
  const capped = Math.min(floored, usdValue * 0.25);
  return Math.round(capped * 100) / 100;
}

function getPajApiKey(): string {
  const key = (process.env.PAJ_API_KEY || "").trim();
  if (!key) {
    throw new Error("PAJ_NOT_CONFIGURED: PAJ_API_KEY is not set on the server.");
  }
  return key;
}

function pajHeaders(): Record<string, string> {
  return {
    "x-api-key": getPajApiKey(),
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

let cachedBanks: { fetchedAt: number; banks: PajBank[] } | null = null;
const BANKS_CACHE_TTL_MS = 60 * 60 * 1000;

export async function getPajBanks(): Promise<PajBank[]> {
  if (cachedBanks && Date.now() - cachedBanks.fetchedAt < BANKS_CACHE_TTL_MS) {
    return cachedBanks.banks;
  }

  const res = await fetch(`${PAJ_BASE_URL}/bank?country=NG`, {
    method: "GET",
    headers: pajHeaders(),
    cache: "no-store",
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Paj Cash /bank failed (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = await res.json();
  const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  const banks: PajBank[] = list
    .filter((b) => b?.code && b?.name)
    .map((b) => ({
      id: String(b.id || b.code),
      name: String(b.name),
      code: String(b.code),
      country: String(b.country || "NG"),
      logo: b.logo ? String(b.logo) : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  cachedBanks = { fetchedAt: Date.now(), banks };
  return banks;
}

let cachedRate: { fetchedAt: number; offRampRate: number; onRampRate: number } | null = null;
const RATE_CACHE_TTL_MS = 5 * 60 * 1000;

export async function getPajNgnRate(): Promise<{ offRampRate: number; onRampRate: number }> {
  if (cachedRate && Date.now() - cachedRate.fetchedAt < RATE_CACHE_TTL_MS) {
    return { offRampRate: cachedRate.offRampRate, onRampRate: cachedRate.onRampRate };
  }

  const res = await fetch(`${PAJ_BASE_URL}/rate?currency=NGN`, {
    method: "GET",
    headers: pajHeaders(),
    cache: "no-store",
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Paj Cash /rate failed (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = await res.json();
  const offRampRate = Number(data?.offRampRate?.rate ?? data?.offRampRate ?? 0);
  const onRampRate = Number(data?.onRampRate?.rate ?? data?.onRampRate ?? 0);

  if (!Number.isFinite(offRampRate) || offRampRate <= 0) {
    throw new Error("Paj Cash returned an invalid NGN off-ramp rate.");
  }

  cachedRate = { fetchedAt: Date.now(), offRampRate, onRampRate };
  return { offRampRate, onRampRate };
}

/**
 * Idempotent NIP bank account verification (does not open an expiring order)
 */
export async function resolvePajBankAccount(
  bankCode: string,
  accountNumber: string
): Promise<PajResolvedBank> {
  const res = await fetch(`${PAJ_BASE_URL}/bank-account`, {
    method: "POST",
    headers: pajHeaders(),
    body: JSON.stringify({
      bankCode: bankCode.trim(),
      accountNumber: accountNumber.trim(),
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = Array.isArray(errBody?.message)
      ? errBody.message.join(", ")
      : errBody?.message || `Bank verification failed (${res.status})`;
    throw new Error(msg);
  }

  const data = await res.json();
  return {
    accountName: String(data.accountName || ""),
    accountNumber: String(data.accountNumber || accountNumber),
    bank: String(data.bank || ""),
    bankCode,
  };
}

/**
 * Create a direct native ZEC -> NGN off-ramp order.
 * Returns a shielded Zcash Unified Address (`u1...`) as `address`.
 */
export async function createPajZecOfframpOrder(params: {
  bankCode: string;
  accountNumber: string;
  amountZec: number;
  usdValueEstimate: number;
  referenceId: string;
  externalUserId?: string;
  narration?: string;
  webhookURL?: string;
}): Promise<{ order: PajZecOfframpResponse; businessFeeUsd: number }> {
  const businessFeeUsd = computePajBusinessUsdcFee(params.usdValueEstimate);

  const payload: Record<string, any> = {
    chain: "ZCASH",
    mint: "ZEC",
    currency: "NGN",
    amount: Number(params.amountZec.toFixed(8)),
    bankCode: params.bankCode.trim(),
    accountNumber: params.accountNumber.trim(),
    referenceId: params.referenceId,
    narration: params.narration || "VeilX Private Payout",
  };

  if (businessFeeUsd > 0) {
    payload.businessUSDCFee = businessFeeUsd;
  }
  if (params.externalUserId) {
    payload.externalUserId = params.externalUserId;
  }
  if (params.webhookURL) {
    payload.webhookURL = params.webhookURL;
  }

  const res = await fetch(`${PAJ_BASE_URL}/offramp`, {
    method: "POST",
    headers: pajHeaders(),
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = Array.isArray(errBody?.message)
      ? errBody.message.join(", ")
      : errBody?.message || `Paj Cash offramp creation failed (${res.status})`;
    const err: any = new Error(msg);
    err.statusCode = res.status;
    err.code = errBody?.code;
    throw err;
  }

  const order = (await res.json()) as PajZecOfframpResponse;
  if (!order?.id || !order?.address) {
    throw new Error("Paj Cash did not return a valid Zcash deposit address.");
  }

  return { order, businessFeeUsd };
}

export function normalizePajStatus(rawStatus: string): "INIT" | "PAJ_PROCESSING" | "COMPLETED" | "FAILED" {
  const upper = String(rawStatus || "").toUpperCase();
  if (upper === "COMPLETED" || upper === "SUCCESS") return "COMPLETED";
  if (upper === "ERROR" || upper === "FAILED" || upper === "CANCELLED") return "FAILED";
  if (upper === "PROCESSING" || upper === "PENDING" || upper === "PENDDING") return "PAJ_PROCESSING";
  return "INIT";
}

export async function getPajTransactionStatus(pajOrderId: string): Promise<{
  id: string;
  rawStatus: string;
  normalizedStatus: "INIT" | "PAJ_PROCESSING" | "COMPLETED" | "FAILED";
  fiatAmount?: number;
  rate?: number;
}> {
  const res = await fetch(`${PAJ_BASE_URL}/transaction/${encodeURIComponent(pajOrderId)}`, {
    method: "GET",
    headers: pajHeaders(),
    cache: "no-store",
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Paj Cash /transaction/${pajOrderId} failed (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = await res.json();
  const rawStatus = String(data?.status || "INIT");
  return {
    id: String(data?.id || pajOrderId),
    rawStatus,
    normalizedStatus: normalizePajStatus(rawStatus),
    fiatAmount: typeof data?.fiatAmount === "number" ? data.fiatAmount : undefined,
    rate: typeof data?.rate === "number" ? data.rate : undefined,
  };
}

/**
 * Stateless BVN/NIN WhatsApp OTP KYC proxies (zero raw BVN/NIN stored by VeilX)
 */
export async function startPajKycSession(params: {
  externalUserId: string;
  idNumber: string;
  idType: "BVN" | "NIN";
}): Promise<{ sessionId: string; status: string; maskedPhone?: string }> {
  const res = await fetch(`${PAJ_BASE_URL}/kyc/sessions`, {
    method: "POST",
    headers: pajHeaders(),
    body: JSON.stringify({
      externalUserId: params.externalUserId,
      idNumber: params.idNumber.trim(),
      idType: params.idType,
      country: "NG",
    }),
    cache: "no-store",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(", ") : data?.message || "KYC start failed";
    throw new Error(msg);
  }
  return {
    sessionId: String(data.id || data.sessionId || ""),
    status: String(data.status || "OTP_SENT"),
    maskedPhone: data.maskedPhone ? String(data.maskedPhone) : undefined,
  };
}

export async function verifyPajKycOtp(sessionId: string, otp: string): Promise<{ status: string }> {
  const res = await fetch(`${PAJ_BASE_URL}/kyc/sessions/${encodeURIComponent(sessionId)}/verify-otp`, {
    method: "POST",
    headers: pajHeaders(),
    body: JSON.stringify({ otp: otp.trim() }),
    cache: "no-store",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(", ") : data?.message || "OTP verification failed";
    throw new Error(msg);
  }
  return { status: String(data.status || "VERIFIED") };
}

/**
 * Verify Paj Cash v2 webhook HMAC-SHA256 signature over `${timestamp}.${rawBody}`
 * with a strict 300-second replay window and constant-time comparison.
 */
export function verifyPajWebhookSignature(params: {
  rawBody: string;
  timestampHeader: string | null;
  signatureHeader: string | null;
  secret?: string;
  nowSeconds?: number;
}): { valid: boolean; reason?: string } {
  const secret = (params.secret ?? process.env.PAJ_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    return { valid: false, reason: "PAJ_WEBHOOK_SECRET not configured" };
  }
  if (!params.timestampHeader || !params.signatureHeader) {
    return { valid: false, reason: "Missing X-PAJ-Timestamp or X-PAJ-Signature header" };
  }

  const ts = parseInt(params.timestampHeader, 10);
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 300) {
    return { valid: false, reason: "Webhook timestamp outside 300-second replay window" };
  }

  const sigMatch = params.signatureHeader.match(/v1=([a-fA-F0-9]{64})/);
  if (!sigMatch) {
    return { valid: false, reason: "Malformed X-PAJ-Signature header" };
  }
  const providedHex = sigMatch[1].toLowerCase();

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${params.rawBody}`)
    .digest("hex")
    .toLowerCase();

  const a = Buffer.from(providedHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "Invalid HMAC signature" };
  }

  return { valid: true };
}
