import { NextRequest, NextResponse } from "next/server";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { lookupTwitterUser } from "@/lib/twitter";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { isSameXAccount } from "@/lib/utils";

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ success: true, tips: [] });
    }
    const tips = await dbService.getTips(user.xUsername, user.userId);
    return NextResponse.json({ success: true, tips });
  } catch (error) {
    console.error("Fetch tips error:", error);
    return NextResponse.json({ success: true, tips: [] });
  }
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`create_tip_${ip}`, { limit: 20, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many tip requests. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const {
      recipientUsername,
      amountZec,
      isAnonymous = true,
      memo,
    } = body;

    const numericAmount = typeof amountZec === "number" ? amountZec : parseFloat(amountZec);
    if (!recipientUsername || typeof recipientUsername !== "string" || !recipientUsername.trim()) {
      return NextResponse.json(
        { error: "Recipient username is required." },
        { status: 400 }
      );
    }

    if (isNaN(numericAmount) || !isFinite(numericAmount) || numericAmount < 0.0002 || numericAmount > 100000) {
      return NextResponse.json(
        { error: "Invalid amount. Minimum tip is 0.0002 ZEC (to cover the 0.0001 ZEC Zcash network miner fee)." },
        { status: 400 }
      );
    }

    const cleanUsername = recipientUsername.replace(/^@+/, "").trim();
    let resolvedXUserId: string | undefined;

    // 1. Check MongoDB User collection first (resolves onboarded users with zero external X API calls)
    try {
      await connectToDatabase();
      const escapedHandle = cleanUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const existingUser = await User.findOne({
        xUsername: { $regex: new RegExp(`^${escapedHandle}$`, "i") },
      })
        .select("xUserId")
        .lean();
      if (existingUser?.xUserId && /^\d+$/.test(existingUser.xUserId)) {
        resolvedXUserId = existingUser.xUserId;
      }
    } catch {
      // Non-fatal: continue to external X lookup
    }

    // 2. Fallback to external X lookup only when recipient is not yet in MongoDB
    if (!resolvedXUserId) {
      try {
        const twitterProfile = await lookupTwitterUser(cleanUsername);
        if (twitterProfile?.xUserId) {
          resolvedXUserId = twitterProfile.xUserId;
        }
      } catch (err) {
        console.warn("Could not lookup numeric X user ID for recipient:", err);
      }
    }

    // SEC-05: In production, require an immutable numeric X user ID for new tips
    // (never silently bind new production funds to a mutable/recyclable username).
    const isNumericId = Boolean(resolvedXUserId && /^\d+$/.test(resolvedXUserId));
    if (process.env.NODE_ENV === "production" && !isNumericId) {
      return NextResponse.json(
        {
          error:
            "RECIPIENT_ID_UNRESOLVED: Could not verify the recipient's immutable X account ID right now. Please retry shortly.",
        },
        { status: 422 }
      );
    }

    const user = await getCurrentUser();
    if (
      user &&
      isSameXAccount(
        { xUsername: user.xUsername, xUserId: user.xUserId },
        { xUsername: cleanUsername, xUserId: resolvedXUserId }
      )
    ) {
      return NextResponse.json(
        { error: "You cannot send a tip to your own account." },
        { status: 400 }
      );
    }

    const tip = await dbService.createTip({
      senderUserId: isAnonymous ? undefined : user?.userId,
      senderUsername: isAnonymous ? undefined : user?.xUsername,
      recipientXUserId: isNumericId ? resolvedXUserId! : cleanUsername,
      recipientUsername: cleanUsername,
      amountZec: numericAmount,
      isAnonymous: Boolean(isAnonymous),
      memo,
    });

    return NextResponse.json({ success: true, tip });
  } catch (error) {
    console.error("Create tip error:", error);
    return NextResponse.json({ error: "Failed to create tip" }, { status: 500 });
  }
}
