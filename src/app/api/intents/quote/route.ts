import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { connectToDatabase } from "@/lib/mongodb";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { resolveXRecipient } from "@/lib/recipient-resolver";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { isSameXAccount } from "@/lib/utils";
import { Tip } from "@/models/Tip";
import { PaymentRequest } from "@/models/PaymentRequest";
import { PaymentLink } from "@/models/PaymentLink";
import { SwapOrderModel } from "@/models/SwapOrder";
import { requestNearConfidentialQuote, requestNearExactOutputQuote } from "@/lib/near-intents";
import { zallet } from "@/lib/zcash";
import { MIN_CROSS_CHAIN_USD } from "@/types/swap";

const FALLBACK_DRY_EVM_ADDRESS = "0x1111111111111111111111111111111111111111";

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`intents_quote_${ip}`, { limit: 30, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `Too many quote requests. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const {
      entityType = "tip",
      entityId,
      tokenId = "usdt-bsc",
      amountInput,
      dry = false,
      recipientUsername,
      refundAddress,
      isAnonymous = true,
      memo,
    } = body;

    // 0. EXACT_OUTPUT path for Payment Requests & PayLink Invoices
    if (entityType === "request" || entityType === "paylink") {
      if (!entityId || typeof entityId !== "string") {
        return NextResponse.json({ error: "entityId is required for request/paylink quote." }, { status: 400 });
      }
      await connectToDatabase();

      let targetEscrowT1 = "";
      let targetZecAmount = 0;

      if (entityType === "request") {
        const reqDoc = await PaymentRequest.findById(entityId);
        if (!reqDoc) return NextResponse.json({ error: "Payment request not found." }, { status: 404 });
        if (["FULFILLED", "SETTLED", "CANCELLED"].includes(reqDoc.status)) {
          return NextResponse.json({ error: `Payment request is already ${reqDoc.status}.` }, { status: 409 });
        }
        targetEscrowT1 = reqDoc.escrowDepositAddress;
        targetZecAmount = reqDoc.amountZec;
      } else {
        const linkDoc = await PaymentLink.findOne({ slug: entityId });
        if (!linkDoc) return NextResponse.json({ error: "Invoice link not found." }, { status: 404 });
        if (["PAID", "SETTLED", "EXPIRED"].includes(linkDoc.status)) {
          return NextResponse.json({ error: `Invoice is already ${linkDoc.status}.` }, { status: 409 });
        }
        targetEscrowT1 = linkDoc.escrowDepositAddress;
        targetZecAmount = linkDoc.amountZec;
      }

      if (!targetEscrowT1 || (!targetEscrowT1.startsWith("t1") && !targetEscrowT1.startsWith("t3"))) {
        return NextResponse.json(
          { error: "This invoice/request uses a shielded-only direct address and cannot receive transparent cross-chain settlement." },
          { status: 400 }
        );
      }

      const safeRefund =
        typeof refundAddress === "string" && /^0x[a-fA-F0-9]{40}$/.test(refundAddress.trim())
          ? refundAddress.trim()
          : FALLBACK_DRY_EVM_ADDRESS;

      if (!dry && safeRefund === FALLBACK_DRY_EVM_ADDRESS) {
        return NextResponse.json(
          { error: "Enter a valid 0x refund address (or connect your EVM wallet) first." },
          { status: 400 }
        );
      }

      const exactQuote = await requestNearExactOutputQuote({
        tokenId,
        targetZecAmount,
        recipientZecAddress: targetEscrowT1,
        refundEvmAddress: safeRefund,
        dry: Boolean(dry),
      });

      if (dry) {
        return NextResponse.json({
          success: true,
          dry: true,
          quote: {
            amountInFormatted: exactQuote.amountInFormatted,
            amountInUnits: exactQuote.amountIn,
            amountInUsd: exactQuote.amountInUsd,
            amountOutZec: exactQuote.amountOutZec,
            minAmountOutZec: exactQuote.minAmountOutZec,
            amountOutUsd: exactQuote.amountOutUsd,
            timeEstimateSeconds: exactQuote.timeEstimateSeconds,
            confidential: exactQuote.confidential,
            appFeeBps: exactQuote.appFeeBps,
          },
        });
      }

      const orderId = `ni_${crypto.randomBytes(12).toString("hex")}`;
      const nowMs = Date.now();
      const expiresAtMs = new Date(exactQuote.deadline).getTime() || nowMs + 20 * 60 * 1000;
      const numericDeposit = parseFloat(exactQuote.amountInFormatted) || 0;

      await SwapOrderModel.create({
        orderId,
        entityType,
        entityId,
        provider: "near_intents",
        fromToken: {
          ...exactQuote.token,
          decimals: exactQuote.liveDecimals,
        },
        zecAmount: exactQuote.amountOutZec,
        minAcceptableAmountZats: exactQuote.minAmountOutZats,
        depositAmount: numericDeposit,
        depositAmountUnits: exactQuote.amountIn,
        depositAddress: exactQuote.depositAddress,
        targetZecAddress: targetEscrowT1,
        refundAddress: safeRefund,
        confidentialMode: exactQuote.confidential,
        appFeeBps: exactQuote.appFeeBps,
        quoteSignature: exactQuote.signature,
        estimatedMinutes: Math.max(1, Math.ceil(exactQuote.timeEstimateSeconds / 60)),
        status: "WAITING_DEPOSIT",
        createdAtMs: nowMs,
        expiresAtMs,
      });

      return NextResponse.json({
        success: true,
        order: {
          orderId,
          entityType,
          entityId,
          fromToken: {
            ...exactQuote.token,
            decimals: exactQuote.liveDecimals,
          },
          zecAmount: exactQuote.amountOutZec,
          minZecAmount: exactQuote.minAmountOutZec,
          depositAmount: numericDeposit,
          depositAmountUnits: exactQuote.amountIn,
          depositAddress: exactQuote.depositAddress,
          targetZecAddress: targetEscrowT1,
          refundAddress: safeRefund,
          confidential: exactQuote.confidential,
          appFeeBps: exactQuote.appFeeBps,
          estimatedMinutes: Math.max(1, Math.ceil(exactQuote.timeEstimateSeconds / 60)),
          status: "WAITING_DEPOSIT",
          createdAt: nowMs,
          expiresAt: expiresAtMs,
        },
      });
    }

    const numericInput = typeof amountInput === "number" ? amountInput : parseFloat(String(amountInput || ""));
    if (!Number.isFinite(numericInput) || numericInput <= 0) {
      return NextResponse.json({ error: "Enter a valid amount." }, { status: 400 });
    }

    // 1. Dry quote preview (no Tip or SwapOrder written to DB)
    if (dry) {
      const safeRefund =
        typeof refundAddress === "string" && /^0x[a-fA-F0-9]{40}$/.test(refundAddress.trim())
          ? refundAddress.trim()
          : FALLBACK_DRY_EVM_ADDRESS;

      const quote = await requestNearConfidentialQuote({
        tokenId,
        amountInput: numericInput,
        recipientZecAddress: zallet.getEscrowTransparentAddress(),
        refundEvmAddress: safeRefund,
        dry: true,
      });

      return NextResponse.json({
        success: true,
        dry: true,
        quote: {
          amountInFormatted: quote.amountInFormatted,
          amountInUsd: quote.amountInUsd,
          amountOutZec: quote.amountOutZec,
          minAmountOutZec: quote.minAmountOutZec,
          amountOutUsd: quote.amountOutUsd,
          timeEstimateSeconds: quote.timeEstimateSeconds,
          confidential: quote.confidential,
          appFeeBps: quote.appFeeBps,
          minCrossChainUsd: MIN_CROSS_CHAIN_USD,
        },
      });
    }

    // 2. Live order creation — validate recipient, refund address, and self-tipping
    if (!recipientUsername || typeof recipientUsername !== "string" || !recipientUsername.trim()) {
      return NextResponse.json({ error: "Recipient username is required." }, { status: 400 });
    }

    if (!refundAddress || typeof refundAddress !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(refundAddress.trim())) {
      return NextResponse.json(
        { error: "Connect your EVM wallet (or provide a valid 0x refund address) before creating a cross-chain tip." },
        { status: 400 }
      );
    }

    const cleanUsername = recipientUsername.replace(/^@+/, "").trim();
    const resolvedRecipient = await resolveXRecipient(cleanUsername);
    const resolvedXUserId = resolvedRecipient?.exists ? resolvedRecipient.xUserId : undefined;
    if (!resolvedXUserId || !/^\d+$/.test(resolvedXUserId)) {
      return NextResponse.json(
        { error: `X account @${cleanUsername} does not exist or could not be verified.` },
        { status: 404 }
      );
    }

    const canonicalUsername = resolvedRecipient?.username || cleanUsername;
    const user = await getCurrentUser();
    if (
      user &&
      isSameXAccount(
        { xUsername: user.xUsername, xUserId: user.xUserId },
        { xUsername: canonicalUsername, xUserId: resolvedXUserId }
      )
    ) {
      return NextResponse.json(
        { error: "You cannot send a tip to your own account." },
        { status: 400 }
      );
    }

    // Preview quote first to get exact ZEC output before creating the per-tip escrow
    const preview = await requestNearConfidentialQuote({
      tokenId,
      amountInput: numericInput,
      recipientZecAddress: zallet.getEscrowTransparentAddress(),
      refundEvmAddress: refundAddress.trim(),
      dry: true,
    });

    if (preview.amountOutZec < 0.0002) {
      return NextResponse.json(
        { error: "Quoted ZEC output is below the 0.0002 ZEC minimum." },
        { status: 400 }
      );
    }

    // Create Tip record with unique deterministic per-tip t1 escrow address
    const tip = await dbService.createTip({
      senderUserId: user?.userId,
      senderUsername: isAnonymous ? undefined : user?.xUsername,
      recipientXUserId: resolvedXUserId,
      recipientUsername: canonicalUsername,
      amountZec: preview.amountOutZec,
      isAnonymous: Boolean(isAnonymous),
      memo,
    });

    const tipId = String((tip as any)._id || (tip as any).id || "");
    const targetEscrowT1 = tip.transparentDepositAddress || tip.escrowDepositAddress || tip.escrowAddress;
    if (!targetEscrowT1 || (!targetEscrowT1.startsWith("t1") && !targetEscrowT1.startsWith("t3"))) {
      return NextResponse.json(
        { error: "Failed to derive transparent Zcash escrow address for cross-chain settlement." },
        { status: 500 }
      );
    }

    // Request LIVE 1Click Confidential Intent quote pointed directly at this tip's t1 escrow
    const liveQuote = await requestNearConfidentialQuote({
      tokenId,
      amountInput: numericInput,
      recipientZecAddress: targetEscrowT1,
      refundEvmAddress: refundAddress.trim(),
      dry: false,
    });

    const orderId = `ni_${crypto.randomBytes(12).toString("hex")}`;
    const nowMs = Date.now();
    const expiresAtMs = new Date(liveQuote.deadline).getTime() || nowMs + 20 * 60 * 1000;

    await connectToDatabase();

    // Commit SwapOrder to MongoDB BEFORE returning depositAddress (audit F07)
    await SwapOrderModel.create({
      orderId,
      tipId,
      entityType: "tip",
      entityId: tipId,
      provider: "near_intents",
      fromToken: {
        ...liveQuote.token,
        decimals: liveQuote.liveDecimals,
      },
      zecAmount: liveQuote.amountOutZec,
      minAcceptableAmountZats: liveQuote.minAmountOutZats,
      depositAmount: numericInput,
      depositAmountUnits: liveQuote.amountIn,
      depositAddress: liveQuote.depositAddress,
      targetZecAddress: targetEscrowT1,
      refundAddress: refundAddress.trim(),
      confidentialMode: liveQuote.confidential,
      appFeeBps: liveQuote.appFeeBps,
      quoteSignature: liveQuote.signature,
      estimatedMinutes: Math.max(1, Math.ceil(liveQuote.timeEstimateSeconds / 60)),
      status: "WAITING_DEPOSIT",
      createdAtMs: nowMs,
      expiresAtMs,
    });

    // Link tip metadata to the NEAR Intent order & slippage floor
    await Tip.findByIdAndUpdate(tipId, {
      $set: {
        amountZec: liveQuote.amountOutZec,
        amountZats: Math.round(liveQuote.amountOutZec * 1e8),
        sourceRail: "evm_near_intents",
        nearIntentId: orderId,
        minAcceptableAmountZats: liveQuote.minAmountOutZats,
      },
    });

    return NextResponse.json({
      success: true,
      tipId,
      order: {
        orderId,
        tipId,
        fromToken: {
          ...liveQuote.token,
          decimals: liveQuote.liveDecimals,
        },
        zecAmount: liveQuote.amountOutZec,
        minZecAmount: liveQuote.minAmountOutZec,
        depositAmount: numericInput,
        depositAmountUnits: liveQuote.amountIn,
        depositAddress: liveQuote.depositAddress,
        targetZecAddress: targetEscrowT1,
        refundAddress: refundAddress.trim(),
        confidential: liveQuote.confidential,
        appFeeBps: liveQuote.appFeeBps,
        estimatedMinutes: Math.max(1, Math.ceil(liveQuote.timeEstimateSeconds / 60)),
        status: "WAITING_DEPOSIT",
        createdAt: nowMs,
        expiresAt: expiresAtMs,
      },
    });
  } catch (error: any) {
    console.error("[/api/intents/quote] Error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to generate cross-chain quote." },
      { status: 400 }
    );
  }
}
