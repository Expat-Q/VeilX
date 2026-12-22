import { NextRequest, NextResponse } from "next/server";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { resolveXRecipient } from "@/lib/recipient-resolver";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { isSameXAccount } from "@/lib/utils";

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ success: true, tips: [] });
    }
    let canonicalUserId = user.userId;
    try {
      await connectToDatabase();
      const dbUser = await User.findOne({ xUserId: user.xUserId }).select("_id").lean();
      if (dbUser?._id) canonicalUserId = String(dbUser._id);
    } catch {
      // fall back to cookie userId
    }
    const tips = await dbService.getTips(user.xUsername, canonicalUserId, false, user.xUserId);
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
    const resolvedRecipient = await resolveXRecipient(cleanUsername);
    const resolvedXUserId = resolvedRecipient?.exists ? resolvedRecipient.xUserId : undefined;
    const isNumericId = Boolean(resolvedXUserId && /^\d+$/.test(resolvedXUserId));

    // SEC-05 & Non-existent account blocking: require a verified X or onboarded VeilX account
    if (!isNumericId) {
      return NextResponse.json(
        {
          error: `RECIPIENT_NOT_FOUND: X account @${cleanUsername} does not exist or could not be verified.`,
        },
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

    const tip = await dbService.createTip({
      // Always link senderUserId for authenticated tippers so they can see their own sent
      // tip & deposit tx hash in Activity; getTips redacts sender fields from recipients
      // whenever isAnonymous is true.
      senderUserId: user?.userId,
      senderUsername: isAnonymous ? undefined : user?.xUsername,
      recipientXUserId: resolvedXUserId!,
      recipientUsername: canonicalUsername,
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
