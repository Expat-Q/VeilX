import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { buildZnsClaimUri, resolveZnsName } from "@/lib/zns";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json(
        { error: "Authentication required to claim a Zcash Name." },
        { status: 401 }
      );
    }

    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`zns_claim_${user.xUserId}_${ip}`, { limit: 15, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many claim attempts. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { name, recipientUa, term, mode } = body;

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Zcash Name is required." }, { status: 400 });
    }
    if (typeof recipientUa !== "string" || !recipientUa.trim()) {
      return NextResponse.json(
        { error: "A valid shielded Unified Address (u1...) is required." },
        { status: 400 }
      );
    }

    const existing = await resolveZnsName(name);

    // Allow owners of an already-registered .zec name to initialize an ownership-signature challenge
    if (mode === "verify_existing") {
      if (!existing.found || !existing.address) {
        return NextResponse.json(
          { error: `${existing.displayName} is not registered on-chain yet.` },
          { status: 404 }
        );
      }
      if (existing.address !== recipientUa.trim()) {
        return NextResponse.json(
          { error: `Connected wallet does not match the on-chain address for ${existing.displayName}.` },
          { status: 403 }
        );
      }

      const challengeNonce = crypto.randomBytes(16).toString("hex");
      const challengeMessage = `VeilX ZNS Bind: ${existing.displayName} | ${user.xUserId} | ${challengeNonce}`;

      await connectToDatabase();
      await User.findOneAndUpdate(
        { xUserId: user.xUserId },
        {
          $set: {
            znsChallengeTarget: existing.displayName,
            znsChallengeNonce: `${existing.address}::${challengeNonce}::verify_existing`,
            znsChallengeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          },
        }
      );

      return NextResponse.json({
        success: true,
        displayName: existing.displayName,
        challengeNonce,
        challengeMessage,
      });
    }

    if (!existing.available) {
      return NextResponse.json(
        { error: `${existing.displayName} is already registered.` },
        { status: 409 }
      );
    }

    const claim = await buildZnsClaimUri({
      name,
      recipientUa: recipientUa.trim(),
      term,
    });

    // Record server-generated random challenge nonce bound to (user.xUserId, name, recipientUa)
    const challengeNonce = crypto.randomBytes(16).toString("hex");
    const challengeMessage = `VeilX ZNS Bind: ${claim.displayName} | ${user.xUserId} | ${challengeNonce}`;

    await connectToDatabase();
    await User.findOneAndUpdate(
      { xUserId: user.xUserId },
      {
        $set: {
          znsChallengeTarget: claim.displayName,
          znsChallengeNonce: `${recipientUa.trim()}::${challengeNonce}::new_claim`,
          znsChallengeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      }
    );

    return NextResponse.json({
      success: true,
      ...claim,
      challengeNonce,
      challengeMessage,
    });
  } catch (error: any) {
    const msg = error?.message || "Failed to generate ZNS claim URI";
    const status =
      msg.includes("INVALID_ZNS_NAME") || msg.includes("ZNS_UA_REQUIRED") ? 400 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
