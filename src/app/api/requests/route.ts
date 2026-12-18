import { NextRequest, NextResponse } from "next/server";
import { dbService } from "@/lib/db-service";
import { getCurrentUser } from "@/lib/auth";
import { zallet } from "@/lib/zcash";
import { isZnsNameFormat, resolveUserBoundZnsPayoutAddress } from "@/lib/zns";
import { resolveXRecipient } from "@/lib/recipient-resolver";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { isSameXAccount } from "@/lib/utils";

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const requests = await dbService.getRequests(user.xUsername);

    // Enrich unconfirmed requests with live confirmation count
    const enriched = await Promise.all(
      requests.map(async (r: any) => {
        if (r.paidTxid && (r.status === "SETTLING" || r.status === "PENDING")) {
          try {
            const rawTx = await zallet.call<any>("getrawtransaction", [r.paidTxid, 1]);
            const confs = rawTx?.confirmations || 0;
            if (confs >= 1) {
              const reqId = (r._id || r.id).toString();
              await dbService.promoteRequestToFulfilled(reqId, r.paidTxid);
              return { ...r, status: "FULFILLED", confirmations: confs };
            }
            return { ...r, confirmations: confs };
          } catch {
            return { ...r, confirmations: 0 };
          }
        }
        return r;
      })
    );

    return NextResponse.json({ success: true, requests: enriched });
  } catch (error) {
    console.error("Fetch requests error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`create_req_${user.xUserId}_${ip}`, { limit: 20, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many requests. Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { targetUsername, amountZec, memo, recipientShieldedUa } = body;

    if (typeof targetUsername !== "string" || !targetUsername.trim()) {
      return NextResponse.json(
        { error: "Target username is required." },
        { status: 400 }
      );
    }

    const cleanTarget = targetUsername.replace(/^@+/, "").trim();
    if (isSameXAccount({ xUsername: user.xUsername, xUserId: user.xUserId }, { xUsername: cleanTarget })) {
      return NextResponse.json(
        { error: "You cannot request a payment from yourself." },
        { status: 400 }
      );
    }

    const resolvedRecipient = await resolveXRecipient(cleanTarget);
    const resolvedTargetXUserId = resolvedRecipient?.exists ? resolvedRecipient.xUserId : undefined;
    if (!resolvedTargetXUserId) {
      return NextResponse.json(
        { error: `RECIPIENT_NOT_FOUND: X account @${cleanTarget} does not exist or could not be verified.` },
        { status: 404 }
      );
    }

    const canonicalTargetUsername = resolvedRecipient?.username || cleanTarget;
    if (
      isSameXAccount(
        { xUsername: user.xUsername, xUserId: user.xUserId },
        { xUsername: canonicalTargetUsername, xUserId: resolvedTargetXUserId }
      )
    ) {
      return NextResponse.json(
        { error: "You cannot request a payment from yourself." },
        { status: 400 }
      );
    }

    let resolvedUa = typeof recipientShieldedUa === "string" ? recipientShieldedUa.trim() : "";
    if (!resolvedUa || isZnsNameFormat(resolvedUa)) {
      const bound = await resolveUserBoundZnsPayoutAddress(user.xUserId);
      if (bound && (!resolvedUa || bound.znsName.toLowerCase() === resolvedUa.toLowerCase())) {
        resolvedUa = bound.address;
      } else if (!resolvedUa) {
        return NextResponse.json(
          { error: "Recipient shielded Zcash address or bound Zcash Name is required." },
          { status: 400 }
        );
      } else {
        return NextResponse.json(
          { error: `Zcash Name '${resolvedUa}' is not bound to your VeilX account.` },
          { status: 400 }
        );
      }
    }

    const parsedAmount = typeof amountZec === "number" ? amountZec : parseFloat(amountZec);
    if (isNaN(parsedAmount) || !isFinite(parsedAmount) || parsedAmount < 0.0002) {
      return NextResponse.json(
        { error: "Amount must be at least 0.0002 ZEC (to cover the 0.0001 ZEC Zcash network miner fee)." },
        { status: 400 }
      );
    }

    // Keep escrow verification active until dedicated creator-UIVK scanner is wired into verifyPaymentTransaction
    const directToCreator = false;

    const request = await dbService.createRequest({
      requesterUserId: user.userId,
      requesterUsername: user.xUsername,
      targetXUserId: resolvedTargetXUserId,
      targetUsername: canonicalTargetUsername,
      amountZec: parsedAmount,
      memo: memo?.trim(),
      recipientShieldedUa: resolvedUa,
      directToCreator,
    });

    return NextResponse.json({ success: true, request });
  } catch (error: any) {
    console.error("Create request error:", error);
    const msg = error.message || "Failed to create request";
    return NextResponse.json(
      { error: msg },
      { status: msg.includes("INVALID_RECIPIENT_ADDRESS") || msg.includes("INVALID_AMOUNT") ? 400 : 500 }
    );
  }
}
