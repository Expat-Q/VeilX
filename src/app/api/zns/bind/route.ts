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
    const { name, registrationTxid, signatureHex, publicKeyHex, method } = body;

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
    const challengeParts = rawChallenge.includes("::") ? rawChallenge.split("::") : [rawChallenge, "", "new_claim"];
    const pendingUa = challengeParts[0] || "";
    const serverNonce = challengeParts[1] || "";
    const challengeMode = challengeParts[2] === "verify_existing" ? "verify_existing" : "new_claim";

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
    // STRICT KEY BINDING (SEC-02): publicKeyHex MUST cryptographically derive to the exact
    // transparent P2PKH address being bound. Never accept an arbitrary unrelated public key
    // or falsely accept a secp256k1 signature as proof of an Orchard-only Unified Address.
    if (
      hasActiveChallenge &&
      serverNonce &&
      typeof signatureHex === "string" &&
      typeof publicKeyHex === "string" &&
      /^[0-9a-fA-F]{128,144}$/.test(signatureHex.trim()) &&
      /^[0-9a-fA-F]{66}$/.test(publicKeyHex.trim())
    ) {
      try {
        const pubBytes = Buffer.from(publicKeyHex.trim(), "hex");
        const sha = crypto.createHash("sha256").update(pubBytes).digest();
        const pubHash160 = crypto.createHash("ripemd160").update(sha).digest();

        // Derive canonical Base58Check P2PKH address from publicKeyHex and compare to resolved.address
        const isMainnetAddr = resolved.address.startsWith("t1");
        const isTestnetAddr = resolved.address.startsWith("tm");
        let pubKeyMatchesResolvedAddress = false;
        if (isMainnetAddr || isTestnetAddr) {
          const prefix = isTestnetAddr ? Buffer.from([0x1d, 0x25]) : Buffer.from([0x1c, 0xb8]);
          const payload = Buffer.concat([prefix, pubHash160]);
          const c1 = crypto.createHash("sha256").update(payload).digest();
          const c2 = crypto.createHash("sha256").update(c1).digest();
          const full = Buffer.concat([payload, c2.subarray(0, 4)]);
          const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
          let num = BigInt("0x" + full.toString("hex"));
          let b58 = "";
          while (num > 0n) {
            b58 = ALPHABET[Number(num % 58n)] + b58;
            num /= 58n;
          }
          for (let i = 0; i < full.length && full[i] === 0; i++) b58 = "1" + b58;
          pubKeyMatchesResolvedAddress = b58 === resolved.address;
        }

        if (pubKeyMatchesResolvedAddress) {
          const challengeMessage = `VeilX ZNS Bind: ${resolved.displayName} | ${user.xUserId} | ${serverNonce}`;
          const msgHash = crypto.createHash("sha256").update(challengeMessage, "utf8").digest();
          const sigValid = secp256k1.verify(
            Buffer.from(signatureHex.trim(), "hex"),
            msgHash,
            pubBytes
          );
          if (sigValid) {
            hasCryptographicProof = true;
            verificationMethod = "signature_proof";
          }
        }
      } catch {
        hasCryptographicProof = false;
      }
    }

    // Proof Path B: Confirmed on-chain Zcash registration transaction ID
    // STRICT TX BINDING (F12 / SEC-02):
    // 1. NEVER permitted for `verify_existing` challenges (prevents replaying public on-chain registration txids).
    // 2. ZNS resolver MUST report a canonical 64-hex `resolved.txid`, and `candidateTxid` MUST match it exactly.
    // 3. Must not be replayed across another VeilX account.
    // 4. Transaction must have >= 1 confirmation, non-zero blocktime, and blocktime >= challenge creation time (no pre-challenge grace).
    const explicitTxid =
      typeof registrationTxid === "string" && /^[0-9a-fA-F]{64}$/.test(registrationTxid.trim())
        ? registrationTxid.trim().toLowerCase()
        : "";
    const resolverTxid =
      typeof resolved.txid === "string" && /^[0-9a-fA-F]{64}$/.test(resolved.txid.trim())
        ? resolved.txid.trim().toLowerCase()
        : "";
    const candidateTxid =
      explicitTxid || (method === "zip321_claim" ? resolverTxid : "");

    if (
      !hasCryptographicProof &&
      hasActiveChallenge &&
      challengeMode === "new_claim" &&
      resolverTxid &&
      candidateTxid &&
      candidateTxid === resolverTxid
    ) {
      try {
        const replayed = await User.findOne({
          znsLastTxid: candidateTxid,
          xUserId: { $ne: user.xUserId },
        }).lean();

        if (!replayed) {
          const rawTx = await zallet.call<any>("getrawtransaction", [candidateTxid, 1]);
          const challengeCreatedAtSec = dbUser.znsChallengeExpiresAt
            ? Math.floor((new Date(dbUser.znsChallengeExpiresAt).getTime() - 60 * 60 * 1000) / 1000)
            : 0;
          const txTime = Number(rawTx?.blocktime || rawTx?.time || 0);
          const minedAfterChallenge =
            challengeCreatedAtSec > 0 && txTime > 0 && txTime >= challengeCreatedAtSec;
          if (rawTx && (rawTx.confirmations || 0) >= 1 && minedAfterChallenge) {
            hasCryptographicProof = true;
            verificationMethod = "zip321_tx_proof";
          }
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
