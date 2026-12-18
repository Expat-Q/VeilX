import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { ZCASH_NETWORK } from "@/lib/zcash";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { encryptViewingKey, validateViewingKey } from "@/lib/viewing-keys";

/**
 * GET /api/wallet/viewing-key
 * Returns non-sensitive viewing key metadata only (never returns raw key material).
 */
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    await connectToDatabase();
    const dbUser = await User.findOne({ xUserId: user.xUserId })
      .select(
        "+encryptedViewingKey viewingKeyType viewingKeyFingerprint viewingKeyWalletAddress viewingKeyNetwork viewingKeyDirectPayEnabled viewingKeyAddedAt znsName znsBoundAddress"
      )
      .lean();

    const hasViewingKey = Boolean(dbUser?.encryptedViewingKey);
    const znsAddressMismatch = Boolean(
      hasViewingKey &&
        dbUser?.znsBoundAddress &&
        dbUser?.viewingKeyWalletAddress &&
        dbUser.znsBoundAddress !== dbUser.viewingKeyWalletAddress
    );
    return NextResponse.json({
      success: true,
      hasViewingKey,
      keyType: hasViewingKey ? dbUser?.viewingKeyType || null : null,
      fingerprint: hasViewingKey ? dbUser?.viewingKeyFingerprint || null : null,
      walletAddress: hasViewingKey ? dbUser?.viewingKeyWalletAddress || null : null,
      network: hasViewingKey ? dbUser?.viewingKeyNetwork || null : null,
      directPayEnabled: hasViewingKey ? Boolean(dbUser?.viewingKeyDirectPayEnabled) : false,
      addedAt: hasViewingKey ? dbUser?.viewingKeyAddedAt || null : null,
      znsName: dbUser?.znsName || null,
      znsBoundAddress: dbUser?.znsBoundAddress || null,
      znsAddressMismatch,
    });
  } catch (err: any) {
    console.error("[viewing-key GET] Error:", err?.message || err);
    return NextResponse.json({ error: "Failed to load viewing key status." }, { status: 500 });
  }
}

/**
 * POST /api/wallet/viewing-key
 * Validates and encrypts a creator's opt-in read-only UIVK (preferred) or UFVK.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const rl = await rateLimitDistributed(`vk_save_${user.xUserId}_${getClientIp(req)}`, {
      limit: 10,
      windowMs: 60000,
    });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawKey = typeof body.viewingKey === "string" ? body.viewingKey.trim() : "";
    const walletAddress =
      typeof body.walletAddress === "string" && body.walletAddress.trim()
        ? body.walletAddress.trim()
        : undefined;
    // Default false until dedicated creator-UIVK scanner is live (prevents PayLink/Request settlement mismatch)
    const directPayEnabled = body.directPayEnabled === true;
    const expectedNet = ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";

    const validation = validateViewingKey(rawKey, expectedNet);
    if (!validation.valid || !validation.keyType || !validation.fingerprint) {
      return NextResponse.json(
        { error: validation.error || "Invalid viewing key." },
        { status: 400 }
      );
    }

    const encrypted = encryptViewingKey(rawKey);
    const now = new Date();

    await connectToDatabase();
    await User.updateOne(
      { xUserId: user.xUserId },
      {
        $set: {
          encryptedViewingKey: encrypted,
          viewingKeyType: validation.keyType,
          viewingKeyFingerprint: validation.fingerprint,
          ...(walletAddress ? { viewingKeyWalletAddress: walletAddress } : {}),
          viewingKeyNetwork: expectedNet,
          viewingKeyDirectPayEnabled: directPayEnabled,
          viewingKeyAddedAt: now,
        },
      }
    );

    return NextResponse.json({
      success: true,
      hasViewingKey: true,
      keyType: validation.keyType,
      fingerprint: validation.fingerprint,
      network: expectedNet,
      directPayEnabled,
      addedAt: now.toISOString(),
    });
  } catch (err: any) {
    console.error("[viewing-key POST] Error:", err?.message || err);
    return NextResponse.json({ error: "Failed to save viewing key." }, { status: 500 });
  }
}

/**
 * PATCH /api/wallet/viewing-key
 * Toggles direct-to-wallet shielded PayLinks & Requests without re-uploading the key.
 */
export async function PATCH(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const rl = await rateLimitDistributed(`vk_patch_${user.xUserId}_${getClientIp(req)}`, {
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
    const directPayEnabled = Boolean(body.directPayEnabled);

    await connectToDatabase();
    const res = await User.updateOne(
      { xUserId: user.xUserId, viewingKeyFingerprint: { $exists: true, $ne: null } },
      { $set: { viewingKeyDirectPayEnabled: directPayEnabled } }
    );
    if (res.matchedCount === 0) {
      return NextResponse.json({ error: "No viewing key is currently saved." }, { status: 404 });
    }
    return NextResponse.json({ success: true, directPayEnabled });
  } catch (err: any) {
    console.error("[viewing-key PATCH] Error:", err?.message || err);
    return NextResponse.json({ error: "Failed to update viewing key preference." }, { status: 500 });
  }
}

/**
 * DELETE /api/wallet/viewing-key
 * Removes the stored viewing key from VeilX immediately.
 */
export async function DELETE(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const rl = await rateLimitDistributed(`vk_del_${user.xUserId}_${getClientIp(req)}`, {
      limit: 10,
      windowMs: 60000,
    });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }
    await connectToDatabase();
    await User.updateOne(
      { xUserId: user.xUserId },
      {
        $unset: {
          encryptedViewingKey: "",
          viewingKeyType: "",
          viewingKeyFingerprint: "",
          viewingKeyWalletAddress: "",
          viewingKeyNetwork: "",
          viewingKeyDirectPayEnabled: "",
          viewingKeyAddedAt: "",
        },
      }
    );
    return NextResponse.json({ success: true, hasViewingKey: false });
  } catch (err: any) {
    console.error("[viewing-key DELETE] Error:", err?.message || err);
    return NextResponse.json({ error: "Failed to remove viewing key." }, { status: 500 });
  }
}
