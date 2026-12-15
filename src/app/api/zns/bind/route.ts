import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { secp256k1 } from "@noble/curves/secp256k1";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { resolveZnsName } from "@/lib/zns";
import { zallet } from "@/lib/zcash";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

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
    const rl = await rateLimitDistributed(`zns_bind_${user.xUserId}_${ip}`, { limit: 15, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many bind attempts. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { name, registrationTxid, signatureHex, publicKeyHex } = body;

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

    // Ownership verification (SEC-05 Round 2):
    // 1. Must match an active, unexpired server-issued challenge from /api/zns/claim-uri
    //    (never fall back to dbUser.defaultShieldedAddress).
    // 2. Must additionally supply independent cryptographic proof: either a confirmed on-chain
    //    registrationTxid OR a valid secp256k1 signature over the server challengeMessage.
    const rawChallenge = typeof dbUser.znsChallengeNonce === "string" ? dbUser.znsChallengeNonce : "";
    const [pendingUa, serverNonce] = rawChallenge.includes("::")
      ? rawChallenge.split("::")
      : [rawChallenge, ""];

    const hasActiveChallenge = Boolean(
      dbUser.znsChallengeTarget === resolved.displayName &&
        pendingUa &&
        pendingUa === resolved.address &&
        dbUser.znsChallengeExpiresAt &&
        new Date(dbUser.znsChallengeExpiresAt).getTime() > Date.now()
    );

    let hasCryptographicProof = false;
    let verificationMethod: "zip321_tx_proof" | "signature_proof" = "zip321_tx_proof";

    // Proof Path A: Valid secp256k1 signature over server-issued challengeMessage
    if (
      hasActiveChallenge &&
      serverNonce &&
      typeof signatureHex === "string" &&
      typeof publicKeyHex === "string" &&
      /^[0-9a-fA-F]{128,144}$/.test(signatureHex.trim()) &&
      /^[0-9a-fA-F]{66}$/.test(publicKeyHex.trim())
    ) {
      try {
        const challengeMessage = `VeilX ZNS Bind: ${resolved.displayName} | ${user.xUserId} | ${serverNonce}`;
        const msgHash = crypto.createHash("sha256").update(challengeMessage, "utf8").digest();
        const sigValid = secp256k1.verify(
          Buffer.from(signatureHex.trim(), "hex"),
          msgHash,
          Buffer.from(publicKeyHex.trim(), "hex")
        );
        if (sigValid) {
          hasCryptographicProof = true;
          verificationMethod = "signature_proof";
        }
      } catch {
        hasCryptographicProof = false;
      }
    }

    // Proof Path B: Confirmed on-chain Zcash registration transaction ID
    if (
      !hasCryptographicProof &&
      hasActiveChallenge &&
      typeof registrationTxid === "string" &&
      /^[0-9a-fA-F]{64}$/.test(registrationTxid.trim())
    ) {
      try {
        const rawTx = await zallet.call<any>("getrawtransaction", [registrationTxid.trim(), 1]);
        if (rawTx && (rawTx.confirmations || 0) >= 1) {
          hasCryptographicProof = true;
          verificationMethod = "zip321_tx_proof";
        }
      } catch {
        hasCryptographicProof = false;
      }
    }

    if (!hasActiveChallenge || !hasCryptographicProof) {
      return NextResponse.json(
        {
          error:
            "OWNERSHIP_VERIFICATION_REQUIRED: Binding requires an active VeilX claim challenge plus either a confirmed registrationTxid or a cryptographic wallet signature over the challenge nonce.",
        },
        { status: 403 }
      );
    }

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
