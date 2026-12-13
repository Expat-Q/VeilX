import { NextRequest, NextResponse } from "next/server";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { validateZcashAddress, ZCASH_NETWORK } from "@/lib/zcash";
import { isZnsNameFormat, resolveUserBoundZnsPayoutAddress } from "@/lib/zns";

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

    // 1. Enforce Authenticated 𝕏 Session
    const user = await getCurrentUser();
    if (!user || !user.xUserId) {
      return NextResponse.json(
        { error: "Authentication required: Please sign in with your 𝕏 account to claim tips." },
        { status: 401 }
      );
    }

    // 2. Parse & Validate Payload (supports Shielded ZEC UA / .zcash OR Cross-Chain EVM payout via NEAR Intents 1Click)
    const body = await req.json().catch(() => ({}));
    const payoutMode = body.payoutMode === "evm" ? "evm" : "zec";

    if (payoutMode === "evm") {
      const recipientEvmAddress = typeof body.recipientEvmAddress === "string" ? body.recipientEvmAddress.trim() : "";
      const evmTokenId = typeof body.evmTokenId === "string" ? body.evmTokenId.trim() : "usdc-base";

      if (!/^0x[a-fA-F0-9]{40}$/.test(recipientEvmAddress)) {
        return NextResponse.json(
          { error: "Valid EVM recipient address (0x...) is required for cross-chain payout." },
          { status: 400 }
        );
      }

      const result = await dbService.claimTip({
        tipId: tipId.trim(),
        payoutMode: "evm",
        evmTokenId,
        recipientEvmAddress,
        claimantXUserId: user.xUserId,
        claimantUsername: user.xUsername,
      });

      return NextResponse.json({
        success: true,
        tip: result.tip,
        claimTxid: result.claimTxid,
        payoutMode: "evm",
        evmSwapDepositAddress: result.evmSwapDepositAddress,
        estimatedEvmOutput: result.estimatedEvmOutput,
        message: "ZEC swept from escrow to NEAR Intents 1Click for EVM settlement!",
      });
    }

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
      payoutMode: "zec",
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
      message.includes("INVALID_RECIPIENT_ADDRESS") ||
      message.includes("INVALID_EVM_ADDRESS") ||
      message.includes("UNSUPPORTED_SWAP_TOKEN")
    ) {
      return NextResponse.json({ error: message }, { status: 400 });
    }

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
