import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { dbService } from "@/lib/db-service";
import { connectToDatabase } from "@/lib/mongodb";
import { SwapOrderModel } from "@/models/SwapOrder";
import { FiatPayoutOrder } from "@/models/FiatPayoutOrder";
import { Tip } from "@/models/Tip";
import { PaymentRequest } from "@/models/PaymentRequest";
import { PaymentLink } from "@/models/PaymentLink";
import { zallet } from "@/lib/zcash";
import { getNearIntentStatus } from "@/lib/near-intents";
import { getPajTransactionStatus } from "@/lib/paj-cash";

export const maxDuration = 60;

function safeCompare(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function isAuthorizedCronRequest(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    // Fail closed in production; only allow unauthenticated local testing in non-production
    return process.env.NODE_ENV !== "production";
  }

  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (safeCompare(token, secret)) return true;
  }

  const cronHeader = req.headers.get("x-cron-secret");
  if (cronHeader && safeCompare(cronHeader, secret)) {
    return true;
  }

  return false;
}

export async function GET(req: NextRequest) {
  return handleReconcile(req);
}

export async function POST(req: NextRequest) {
  return handleReconcile(req);
}

async function handleReconcile(req: NextRequest) {
  try {
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json(
        { error: "UNAUTHORIZED: Invalid or missing CRON_SECRET." },
        { status: 401 }
      );
    }

    // Run pending tip claims, pending invoice/request forwards, 30-day tip expiration,
    // plus in-flight NEAR Intents cross-chain swaps and Paj Cash NGN bank payouts
    const [tipsSettled, forwardsSettled, expiredSettled, intentsSettled, pajSettled] = await Promise.allSettled([
      dbService.reconcilePendingTips(),
      dbService.reconcilePendingForwards(),
      dbService.expireOldTips(),
      reconcileInFlightNearIntents(),
      reconcileInFlightPajOrders(),
    ]);

    const reconciledTips = tipsSettled.status === "fulfilled" ? tipsSettled.value : [];
    const reconciledForwards = forwardsSettled.status === "fulfilled" ? forwardsSettled.value : [];
    const expiredResults = expiredSettled.status === "fulfilled" ? expiredSettled.value : { expiredCount: 0 };
    const reconciledIntentsCount = intentsSettled.status === "fulfilled" ? intentsSettled.value : 0;
    const reconciledPajCount = pajSettled.status === "fulfilled" ? pajSettled.value : 0;

    if (tipsSettled.status === "rejected") {
      console.warn("[Cron Reconcile] Pending tips sweep warning:", tipsSettled.reason);
    }
    if (forwardsSettled.status === "rejected") {
      console.warn("[Cron Reconcile] Pending forwards sweep warning:", forwardsSettled.reason);
    }
    if (expiredSettled.status === "rejected") {
      console.warn("[Cron Reconcile] Expired tips sweep warning:", expiredSettled.reason);
    }
    if (intentsSettled.status === "rejected") {
      console.warn("[Cron Reconcile] NEAR Intents sweep warning:", intentsSettled.reason);
    }
    if (pajSettled.status === "rejected") {
      console.warn("[Cron Reconcile] Paj Cash sweep warning:", pajSettled.reason);
    }

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      reconciledTipsCount: Array.isArray(reconciledTips) ? reconciledTips.length : 0,
      reconciledForwardsCount: Array.isArray(reconciledForwards) ? reconciledForwards.length : 0,
      expiredCount: expiredResults?.expiredCount || 0,
      reconciledIntentsCount,
      reconciledPajCount,
      reconciledTips,
      reconciledForwards,
      expiredResults,
    });
  } catch (error: any) {
    console.error("Cron reconciliation worker error:", error);
    return NextResponse.json(
      { error: error?.message || "Internal error during payout reconciliation." },
      { status: 500 }
    );
  }
}

async function reconcileInFlightNearIntents(): Promise<number> {
  await connectToDatabase();
  const pending = await SwapOrderModel.find({
    provider: "near_intents",
    status: { $in: ["WAITING_DEPOSIT", "DETECTED", "CONVERTING"] },
  }).limit(20);

  let updated = 0;
  for (const order of pending) {
    try {
      if (order.status === "WAITING_DEPOSIT" && Date.now() > order.expiresAtMs) {
        order.status = "EXPIRED";
        await order.save();
        updated++;
        continue;
      }

      const live = await getNearIntentStatus(order.depositAddress);
      order.providerStatus = live.status;
      if (live.depositTxHash && !order.depositTxHash) order.depositTxHash = live.depositTxHash;

      if (live.mappedStatus === "SETTLED" && live.destinationZecTxid) {
        const minZec = order.minAcceptableAmountZats
          ? order.minAcceptableAmountZats / 1e8
          : order.zecAmount * 0.98;
        const ver = await zallet.verifyPaymentTransaction({
          txid: live.destinationZecTxid,
          expectedAddress: order.targetZecAddress,
          expectedAmountZec: order.zecAmount,
          minAcceptableAmountZec: minZec,
          allowTransparentInflow: true,
          minConfirmations: 0,
        });
        if (ver.verified) {
          order.settlementZecTxid = live.destinationZecTxid;
          order.settlementZecVout = ver.fundingVout ?? 0;
          order.status = "SETTLED";
          await order.save();
          if (order.entityType === "request" && order.entityId) {
            await PaymentRequest.findOneAndUpdate(
              { _id: order.entityId, status: { $in: ["PENDING", "ACCEPTED"] } },
              { $set: { status: "SETTLING", paidTxid: live.destinationZecTxid, paidAt: new Date() } }
            );
          } else if (order.entityType === "paylink" && order.entityId) {
            await PaymentLink.findOneAndUpdate(
              { slug: order.entityId, status: { $in: ["UNPAID", "SETTLING"] } },
              { $set: { status: "PAID", paidTxid: live.destinationZecTxid, paidAt: new Date() } }
            );
          } else if (order.tipId) {
            const actualZec = ver.actualAmountZec || order.zecAmount;
            await Tip.findOneAndUpdate(
              { _id: order.tipId, status: { $in: ["CREATED", "FUNDING_DETECTED"] } },
              {
                $set: {
                  status: "FUNDED",
                  fundingTxid: live.destinationZecTxid,
                  fundingVout: ver.fundingVout ?? 0,
                  fundingBlockHeight: ver.blockHeight,
                  amountZec: actualZec,
                  amountZats: Math.round(actualZec * 1e8),
                  finalizedAmountZats: Math.round(actualZec * 1e8),
                },
              }
            );
          }
          updated++;
        }
      } else if (live.mappedStatus !== order.status && live.mappedStatus !== "SETTLED") {
        order.status = live.mappedStatus;
        await order.save();
        updated++;
      }
    } catch {
      // ignore individual order errors during cron sweep
    }
  }
  return updated;
}

async function reconcileInFlightPajOrders(): Promise<number> {
  if (!process.env.PAJ_API_KEY) return 0;
  await connectToDatabase();
  const pending = await FiatPayoutOrder.find({
    status: { $in: ["INIT", "ZEC_BROADCASTED", "PAJ_PROCESSING"] },
  }).limit(20);

  let updated = 0;
  for (const order of pending) {
    try {
      if (order.status === "INIT" && order.expiresAt.getTime() <= Date.now()) {
        order.status = "EXPIRED";
        await order.save();
        updated++;
        continue;
      }
      if (!order.pajOrderId) continue;
      const live = await getPajTransactionStatus(order.pajOrderId);
      if (live.normalizedStatus === "COMPLETED") {
        order.status = "COMPLETED";
        order.completedAt = new Date();
        await order.save();
        updated++;
      } else if (live.normalizedStatus === "FAILED") {
        order.status = "FAILED";
        await order.save();
        updated++;
      } else if (live.normalizedStatus === "PAJ_PROCESSING" && order.status !== "PAJ_PROCESSING") {
        order.status = "PAJ_PROCESSING";
        await order.save();
        updated++;
      }
    } catch {
      // ignore individual order errors
    }
  }
  return updated;
}
