import { NextRequest, NextResponse } from "next/server";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { validateZcashAddress, ZCASH_NETWORK } from "@/lib/zcash";
import { isZnsNameFormat, resolveUserBoundZnsPayoutAddress } from "@/lib/zns";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

export const maxDuration = 60; // 60 seconds for zero-knowledge proof generation and on-chain broadcast

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const tipId = params.id;
    if (!tipId?.trim()) {
      return NextResponse.json({ error: "Tip ID is required." }, { status: 400 });
    }

    // 1. Enforce Authenticated 𝕏 Session & Rate Limit (SEC-10)
    const user = await getCurrentUser();
    if (!user || !user.xUserId) {
      return NextResponse.json(
        { error: "Authentication required: Please sign in with your 𝕏 account to claim tips." },
        { status: 401 }
      );
    }

    const rl = await rateLimitDistributed(`tip_claim_${user.xUserId}_${getClientIp(req)}`, { limit: 15, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many claim requests. Please retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    // 2. Parse & Validate Payload (supports explicit UA or bound Zcash Name)
    const body = await req.json().catch(() => ({}));
    let targetAddress = typeof body.recipientShieldedAddress === "string" ? body.recipientShieldedAddress.trim() : "";

    if (!targetAddress || isZnsNameFormat(targetAddress)) {
      const bound = await resolveUserBoundZnsPayoutAddress(user.xUserId);
      if (bound && (!targetAddress || bound.znsName.toLowerCase() === targetAddress.toLowerCase())) {
        targetAddress = bound.address;
      } else if (!targetAddress) {
        return NextResponse.json(
          { error: "Recipient shielded Zcash address or bound Zcash Name is required." },
          { status: 400 }
        );
      } else {
        return NextResponse.json(
          { error: `Zcash Name '${targetAddress}' is not bound to your VeilX account. Please bind it first or enter a u1... address.` },
          { status: 400 }
        );
      }
    }

    if (targetAddress.startsWith("zs1") || targetAddress.startsWith("ztestsapling1")) {
      return NextResponse.json(
        {
          error:
            "ZIP-219: New deposits to legacy Sapling (zs1/ztestsapling1) addresses are disabled for NU8. Please use a Unified Address (u1/zu1 or utest1/zutest1).",
        },
        { status: 400 }
      );
    }

    if (!validateZcashAddress(targetAddress, ZCASH_NETWORK)) {
      return NextResponse.json(
        { error: `Invalid Zcash address for network '${ZCASH_NETWORK}': Must be a valid shielded or transparent address.` },
        { status: 400 }
      );
    }

    // 3. Process Concurrency-Safe Claim
    const result = await dbService.claimTip({
      tipId: tipId.trim(),
      recipientShieldedAddress: targetAddress,
      claimantXUserId: user.xUserId,
      claimantUsername: user.xUsername,
    });

    return NextResponse.json({
      success: true,
      tip: result.tip,
      claimTxid: result.claimTxid,
      message: "Tip successfully claimed and broadcasted to Zcash network!",
    });
  } catch (error: any) {
    const message = error.message || "Failed to process tip claim";
    console.error("Claim tip error:", message);

    if (message.includes("UNAUTHORIZED_CLAIMANT")) {
      return NextResponse.json(
        { error: "Forbidden: You cannot claim a tip intended for a different 𝕏 account." },
        { status: 403 }
      );
    }

    if (message.includes("TIP_NOT_FOUND")) {
      return NextResponse.json({ error: "Tip not found." }, { status: 404 });
    }

    if (message.includes("SHIELDED_ESCROW_CONFIRMING") || message.includes("PAYOUT_DISPATCH_UNCERTAIN")) {
      return NextResponse.json(
        {
          error: "Escrow funds are confirming on-chain. Please wait 1–2 minutes for the note witness to synchronize, then retry.",
          retryable: true,
        },
        { status: 409 }
      );
    }

    if (message.includes("TIP_CLAIM_IN_PROGRESS")) {
      return NextResponse.json(
        {
          error: "A claim for this tip is currently processing or confirming on-chain. Please check back shortly.",
          retryable: true,
        },
        { status: 409 }
      );
    }

    if (
      message.includes("TIP_NOT_FUNDED") ||
      message.includes("TIP_ALREADY_CLAIMED") ||
      message.includes("INVALID_RECIPIENT_ADDRESS")
    ) {
      return NextResponse.json({ error: message }, { status: 400 });
    }

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
