import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { connectToDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/auth";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { Tip } from "@/models/Tip";
import { FiatPayoutOrder } from "@/models/FiatPayoutOrder";
import { createPajZecOfframpOrder, getPajBusinessFeeBps } from "@/lib/paj-cash";

const PAJ_SAFE_WINDOW_MS = 90 * 60 * 1000; // 90-min hard guard (before Paj's 2-hour pool reclaim)

function maskAccountNumber(acct: string): string {
  const clean = acct.replace(/\D/g, "");
  if (clean.length <= 4) return clean;
  return `${"*".repeat(clean.length - 4)}${clean.slice(-4)}`;
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Sign in with X to withdraw to your bank." }, { status: 401 });
    }

    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`paj_create_${user.xUserId}_${ip}`, { limit: 10, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json({ error: "Too many withdrawal requests. Wait a moment." }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const tipId = String(body?.tipId || "").trim();
    const bankCode = String(body?.bankCode || "").trim();
    const accountNumber = String(body?.accountNumber || "").replace(/\D/g, "");
    const zecUsdPrice = Number(body?.zecUsdPrice || 0);

    if (!tipId || !bankCode || accountNumber.length !== 10) {
      return NextResponse.json(
        { error: "tipId, bankCode, and a 10-digit Nigerian account number are required." },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // Verify authenticated recipient owns this funded tip
    const tip = await Tip.findById(tipId);
    if (!tip) {
      return NextResponse.json({ error: "Tip not found." }, { status: 404 });
    }
    if (tip.recipientXUserId !== user.xUserId) {
      return NextResponse.json({ error: "Unauthorized: You are not the recipient of this tip." }, { status: 403 });
    }
    if (!["FUNDED", "EXPIRED"].includes(tip.status)) {
      return NextResponse.json(
        { error: `Tip cannot be withdrawn in state ${tip.status}.` },
        { status: 409 }
      );
    }

    // Net ZEC leaving escrow after Zcash miner fee (0.0001 ZEC)
    const netAmountZec = Math.max(0, Number((tip.amountZec - 0.0001).toFixed(8)));
    if (netAmountZec <= 0.0001) {
      return NextResponse.json(
        { error: "Tip amount is too small to withdraw after the 0.0001 ZEC network fee." },
        { status: 400 }
      );
    }

    // Check for an existing active non-expired FiatPayoutOrder (prevents duplicate Paj orders!)
    const existing = await FiatPayoutOrder.findOne({
      tipId: tip.id,
      status: { $in: ["INIT", "SHIELDING", "ZEC_BROADCASTED", "PAJ_PROCESSING", "COMPLETED"] },
    });

    if (existing) {
      if (existing.status === "INIT" && existing.expiresAt.getTime() <= Date.now()) {
        existing.status = "EXPIRED";
        await existing.save();
      } else if (existing.pajDepositUa) {
        return NextResponse.json({
          success: true,
          reused: true,
          order: {
            orderId: existing.orderId,
            pajOrderId: existing.pajOrderId,
            pajDepositUa: existing.pajDepositUa,
            amountZec: existing.amountZec,
            estimatedNgn: existing.estimatedNgn,
            appliedRate: existing.appliedRate,
            businessFeeUsd: existing.businessFeeUsd,
            businessFeeBps: existing.businessFeeBps,
            bankName: existing.bankName,
            accountName: existing.accountName,
            maskedAccountNumber: existing.maskedAccountNumber,
            status: existing.status,
            expiresAt: existing.expiresAt.toISOString(),
          },
        });
      }
    }

    const orderId = `paj_${crypto.randomBytes(12).toString("hex")}`;
    const usdEstimate = zecUsdPrice > 0 ? netAmountZec * zecUsdPrice : netAmountZec * 600;
    const appBaseUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");
    const webhookURL = appBaseUrl ? `${appBaseUrl}/api/webhooks/paj` : undefined;

    const { order: pajRes, businessFeeUsd } = await createPajZecOfframpOrder({
      bankCode,
      accountNumber,
      amountZec: netAmountZec,
      usdValueEstimate: usdEstimate,
      referenceId: orderId,
      narration: `VeilX @${user.xUsername}`,
      webhookURL,
    });

    const expiresAt = new Date(Date.now() + PAJ_SAFE_WINDOW_MS);

    const saved = await FiatPayoutOrder.create({
      orderId,
      tipId: tip.id,
      recipientXUserId: user.xUserId,
      pajOrderId: pajRes.id,
      pajDepositUa: pajRes.address,
      amountZec: netAmountZec,
      estimatedNgn: pajRes.fiatAmount,
      appliedRate: pajRes.rate,
      businessFeeUsd,
      businessFeeBps: getPajBusinessFeeBps(),
      bankCode,
      bankName: pajRes.bank,
      maskedAccountNumber: maskAccountNumber(accountNumber),
      accountName: pajRes.accountName,
      status: "INIT",
      expiresAt,
    });

    return NextResponse.json({
      success: true,
      order: {
        orderId: saved.orderId,
        pajOrderId: saved.pajOrderId,
        pajDepositUa: saved.pajDepositUa,
        amountZec: saved.amountZec,
        estimatedNgn: saved.estimatedNgn,
        appliedRate: saved.appliedRate,
        businessFeeUsd: saved.businessFeeUsd,
        businessFeeBps: saved.businessFeeBps,
        bankName: saved.bankName,
        accountName: saved.accountName,
        maskedAccountNumber: saved.maskedAccountNumber,
        status: saved.status,
        expiresAt: saved.expiresAt.toISOString(),
      },
    });
  } catch (error: any) {
    console.error("[POST /api/offramp/create] Error:", error);
    const msg = error?.message || "Failed to initialize bank payout.";
    const kycRequired =
      msg.toLowerCase().includes("kyc") ||
      msg.toLowerCase().includes("bvn") ||
      msg.toLowerCase().includes("externaluserid");
    return NextResponse.json(
      { error: msg, kycRequired },
      { status: error?.statusCode || 400 }
    );
  }
}
