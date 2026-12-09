import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { resolveZnsName } from "@/lib/zns";
import { rateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json(
        { error: "Authentication required to bind a Zcash Name." },
        { status: 401 }
      );
    }

    const ip = getClientIp(req);
    const rl = rateLimit(`zns_bind_${user.xUserId}_${ip}`, { limit: 15, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many bind attempts. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { name, walletAddress, method } = body;

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Zcash Name is required." }, { status: 400 });
    }

    const resolved = await resolveZnsName(name);
    if (!resolved.found || !resolved.address) {
      return NextResponse.json(
        {
          error: `${resolved.displayName} is not yet confirmed on-chain. If you just sent the claim transaction, wait ~75 seconds for 1 block confirmation and retry.`,
          retryable: true,
        },
        { status: 404 }
      );
    }

    await connectToDatabase();
    const dbUser = await User.findOne({ xUserId: user.xUserId }).lean();
    if (!dbUser) {
      return NextResponse.json({ error: "User record not found." }, { status: 404 });
    }

    // Prevent another VeilX account from binding the same zNS name simultaneously
    const existingOwner = await User.findOne({
      znsName: resolved.displayName,
      xUserId: { $ne: user.xUserId },
    }).lean();
    if (existingOwner) {
      return NextResponse.json(
        { error: `${resolved.displayName} is already bound to another VeilX account.` },
        { status: 409 }
      );
    }

    // 1. zip321_claim: User initiated a claim from VeilX for this exact name & UA, and on-chain resolution now matches
    // 2. wallet_match: User connected their Zcash wallet (e.g. Noir) and its address matches resolved.address
    const cleanWalletAddr = typeof walletAddress === "string" ? walletAddress.trim() : "";
    const pendingUa = dbUser.znsChallengeNonce || dbUser.defaultShieldedAddress;
    const matchesPendingClaim = Boolean(
      dbUser.znsChallengeTarget === resolved.displayName &&
        pendingUa === resolved.address &&
        dbUser.znsChallengeExpiresAt &&
        new Date(dbUser.znsChallengeExpiresAt).getTime() > Date.now()
    );
    const matchesConnectedWallet = Boolean(
      method !== "zip321_claim" && cleanWalletAddr && cleanWalletAddr === resolved.address
    );

    if (!matchesConnectedWallet && !matchesPendingClaim) {
      return NextResponse.json(
        {
          error:
            "OWNERSHIP_VERIFICATION_REQUIRED: To prevent binding someone else's name, connect your Zcash wallet (Noir) matching the name's Unified Address or complete a claim initiated from VeilX.",
        },
        { status: 403 }
      );
    }

    const verificationMethod =
      method === "zip321_claim" || matchesPendingClaim ? "zip321_claim" : "wallet_match";

    const updated = await User.findOneAndUpdate(
      { xUserId: user.xUserId },
      {
        $set: {
          znsName: resolved.displayName,
          znsBoundAddress: resolved.address,
          znsLastTxid: resolved.txid,
          znsVerifiedAt: new Date(),
          znsVerificationMethod: verificationMethod,
          defaultShieldedAddress: resolved.address,
        },
        $unset: {
          znsChallengeNonce: "",
          znsChallengeTarget: "",
          znsChallengeExpiresAt: "",
        },
      },
      { new: true }
    ).lean();

    return NextResponse.json({
      success: true,
      znsName: updated?.znsName,
      znsBoundAddress: updated?.znsBoundAddress,
      znsVerifiedAt: updated?.znsVerifiedAt,
      message: `${resolved.displayName} verified and bound to your VeilX account!`,
    });
  } catch (error: any) {
    const msg = error?.message || "Failed to bind Zcash Name";
    const status = msg.includes("INVALID_ZNS_NAME") ? 400 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}

export async function DELETE() {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectToDatabase();
    await User.findOneAndUpdate(
      { xUserId: user.xUserId },
      {
        $unset: {
          znsName: "",
          znsBoundAddress: "",
          znsLastTxid: "",
          znsVerifiedAt: "",
          znsVerificationMethod: "",
        },
      }
    );

    return NextResponse.json({
      success: true,
      message: "Zcash Name unbound from your VeilX account.",
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to unbind Zcash Name" },
      { status: 500 }
    );
  }
}
