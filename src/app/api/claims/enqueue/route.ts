import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { validateZcashAddress, ZCASH_NETWORK } from "@/lib/zcash";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { defaultPayoutEngine } from "@/lib/payout-engine";
import { dbService } from "@/lib/db-service";
import { deriveTipEscrowKeypair } from "@/lib/escrow/tip-escrow-keys";

/**
 * Durable Asynchronous Claim Enqueue Endpoint (SEC-08)
 * Authenticates the recipient, validates ownership & destination, and enqueues
 * a durable PayoutIntent without blocking on long-running proving/broadcasting.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user || !user.xUserId) {
      return NextResponse.json(
        { error: "Authentication required to enqueue a claim." },
        { status: 401 }
      );
    }

    const rl = await rateLimitDistributed(`claim_enqueue_${user.xUserId}_${getClientIp(req)}`, {
      limit: 20,
      windowMs: 60000,
    });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawId = typeof body.tipId === "string" ? body.tipId : typeof body.entityId === "string" ? body.entityId : "";
    const tipId = rawId.trim();
    const destinationAddress =
      typeof body.destinationAddress === "string" ? body.destinationAddress.trim() : "";
    const idempotencyKey =
      typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;

    if (!tipId || !destinationAddress) {
      return NextResponse.json(
        { error: "tipId and destinationAddress are required." },
        { status: 400 }
      );
    }

    if (!validateZcashAddress(destinationAddress, ZCASH_NETWORK)) {
      return NextResponse.json(
        { error: `Invalid Zcash address for network '${ZCASH_NETWORK}'.` },
        { status: 400 }
      );
    }

    const tip = await dbService.getTipById(tipId);
    if (!tip) {
      return NextResponse.json({ error: "Tip not found." }, { status: 404 });
    }

    if (tip.status !== "FUNDED") {
      return NextResponse.json(
        { error: `Tip cannot be enqueued in status '${tip.status}'.` },
        { status: 409 }
      );
    }

    // Strict ownership check
    const hasNumericRecipientId =
      typeof tip.recipientXUserId === "string" && /^\d+$/.test(tip.recipientXUserId);
    const isOwner = hasNumericRecipientId
      ? tip.recipientXUserId === user.xUserId
      : Boolean(
          user.xUsername &&
            (tip.recipientXUserId?.toLowerCase() === user.xUsername.toLowerCase() ||
              tip.recipientUsernameSnapshot?.toLowerCase() === user.xUsername.toLowerCase())
        );

    if (!isOwner) {
      return NextResponse.json(
        { error: "Forbidden: Authenticated user does not own this tip." },
        { status: 403 }
      );
    }

    const activeNet = ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";
    const escrowAddress =
      tip.transparentDepositAddress ||
      tip.escrowDepositAddress ||
      deriveTipEscrowKeypair(tipId, activeNet).address;
    const amountZats = tip.amountZats || Math.round(tip.amountZec * 1e8);

    const { intent, deduplicated } = await defaultPayoutEngine.enqueueIntent({
      idempotencyKey,
      entityType: "tip",
      entityId: tipId,
      claimantXUserId: user.xUserId,
      destinationAddress,
      amountZats,
      escrowAddress,
      fundingTxid: tip.fundingTxid,
    });

    return NextResponse.json(
      {
        success: true,
        deduplicated,
        intent: {
          intentId: intent.intentId,
          status: intent.status,
          entityId: intent.entityId,
          broadcastTxid: intent.broadcastTxid,
          confirmations: intent.confirmations,
        },
      },
      { status: deduplicated ? 200 : 202 }
    );
  } catch (err: any) {
    const msg = err?.message || "Failed to enqueue claim";
    if (msg.includes("PAYOUTS_HALTED")) {
      return NextResponse.json({ error: msg }, { status: 503 });
    }
    if (msg.includes("PAYOUT_INTENT_EXISTS")) {
      return NextResponse.json({ error: msg }, { status: 409 });
    }
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
