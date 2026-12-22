import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { SwapOrderModel } from "@/models/SwapOrder";
import { Tip } from "@/models/Tip";
import { PaymentRequest } from "@/models/PaymentRequest";
import { PaymentLink } from "@/models/PaymentLink";
import { zallet } from "@/lib/zcash";
import { getNearIntentStatus, submitNearDepositHint } from "@/lib/near-intents";

/**
 * POST /api/intents/status
 * Accepts an optional source-chain EVM tx hash hint from the browser and forwards it
 * to 1Click /v0/deposit/submit. NEVER marks the order SETTLED from caller input.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { orderId, depositTxHash } = body;

    if (!orderId || typeof orderId !== "string") {
      return NextResponse.json({ error: "orderId is required." }, { status: 400 });
    }

    await connectToDatabase();
    const order = await SwapOrderModel.findOne({ orderId });
    if (!order) {
      return NextResponse.json({ error: "Swap order not found." }, { status: 404 });
    }

    if (depositTxHash && typeof depositTxHash === "string" && /^0x[a-fA-F0-9]{64}$/.test(depositTxHash.trim())) {
      const cleanHash = depositTxHash.trim();
      if (!order.depositTxHash) {
        order.depositTxHash = cleanHash;
        if (order.status === "WAITING_DEPOSIT") {
          order.status = "DETECTED";
        }
        await order.save();
      }
      await submitNearDepositHint(order.depositAddress, cleanHash);
    }

    return NextResponse.json({
      success: true,
      orderId: order.orderId,
      status: order.status,
      depositTxHash: order.depositTxHash,
    });
  } catch (error: any) {
    console.error("[POST /api/intents/status] Error:", error);
    return NextResponse.json({ error: error?.message || "Failed to record deposit hint." }, { status: 500 });
  }
}

/**
 * GET /api/intents/status?orderId=...
 * Polls 1Click /v0/status and, once ZEC settlement is reported, verifies the actual
 * Zcash transaction on-chain before promoting the Tip to FUNDED.
 */
export async function GET(req: NextRequest) {
  try {
    const orderId = req.nextUrl.searchParams.get("orderId");
    if (!orderId) {
      return NextResponse.json({ error: "orderId query parameter is required." }, { status: 400 });
    }

    await connectToDatabase();
    const order = await SwapOrderModel.findOne({ orderId });
    if (!order) {
      return NextResponse.json({ error: "Swap order not found." }, { status: 404 });
    }

    // Already finalized
    if (order.status === "SETTLED") {
      return NextResponse.json({
        success: true,
        order: {
          orderId: order.orderId,
          tipId: order.tipId,
          status: order.status,
          depositTxHash: order.depositTxHash,
          settlementZecTxid: order.settlementZecTxid,
          zecAmount: order.zecAmount,
        },
      });
    }

    // Check expiration if still waiting
    if (order.status === "WAITING_DEPOSIT" && Date.now() > order.expiresAtMs) {
      order.status = "EXPIRED";
      await order.save();
      return NextResponse.json({
        success: true,
        order: { orderId: order.orderId, tipId: order.tipId, status: "EXPIRED" },
      });
    }

    const live = await getNearIntentStatus(order.depositAddress);
    order.providerStatus = live.status;
    if (live.depositTxHash && !order.depositTxHash) {
      order.depositTxHash = live.depositTxHash;
    }

    if (live.mappedStatus === "SETTLED" && live.destinationZecTxid) {
      const zecTxid = live.destinationZecTxid.trim();
      const minZec = order.minAcceptableAmountZats
        ? order.minAcceptableAmountZats / 1e8
        : order.zecAmount * 0.98;

      // Authoritative on-chain Zcash verification before marking Tip FUNDED
      const verification = await zallet.verifyPaymentTransaction({
        txid: zecTxid,
        expectedAddress: order.targetZecAddress,
        expectedAmountZec: order.zecAmount,
        minAcceptableAmountZec: minZec,
        allowTransparentInflow: true,
        minConfirmations: 0,
      });

      if (verification.verified) {
        order.settlementZecTxid = zecTxid;
        order.settlementZecVout = verification.fundingVout ?? 0;
        order.status = "SETTLED";
        if (verification.actualAmountZec && verification.actualAmountZec > 0) {
          order.zecAmount = verification.actualAmountZec;
        }
        await order.save();

        if (order.entityType === "request" && order.entityId) {
          await PaymentRequest.findOneAndUpdate(
            { _id: order.entityId, status: { $in: ["PENDING", "ACCEPTED"] } },
            {
              $set: {
                status: "SETTLING",
                paidTxid: zecTxid,
                paidAt: new Date(),
              },
            }
          );
        } else if (order.entityType === "paylink" && order.entityId) {
          await PaymentLink.findOneAndUpdate(
            { slug: order.entityId, status: { $in: ["UNPAID", "SETTLING"] } },
            {
              $set: {
                status: "PAID",
                paidTxid: zecTxid,
                paidAt: new Date(),
              },
            }
          );
        } else {
          const actualZec = verification.actualAmountZec || order.zecAmount;
          const tipFilter = order.tipId
            ? { _id: order.tipId, status: { $in: ["CREATED", "FUNDING_DETECTED"] } }
            : {
                $or: [
                  { transparentDepositAddress: order.targetZecAddress },
                  { escrowDepositAddress: order.targetZecAddress },
                  { escrowAddress: order.targetZecAddress },
                ],
                status: { $in: ["CREATED", "FUNDING_DETECTED"] },
              };
          await Tip.findOneAndUpdate(tipFilter, {
            $set: {
              status: "FUNDED",
              fundingTxid: zecTxid,
              fundingVout: verification.fundingVout ?? 0,
              fundingBlockHeight: verification.blockHeight,
              amountZec: actualZec,
              amountZats: Math.round(actualZec * 1e8),
              finalizedAmountZats: Math.round(actualZec * 1e8),
            },
          });
        }
      } else {
        // ZEC tx not yet indexed on our Zcash RPC node — keep CONVERTING until confirmed
        order.status = "CONVERTING";
        order.settlementZecTxid = zecTxid;
        await order.save();
      }
    } else if (live.mappedStatus !== "SETTLED") {
      order.status = live.mappedStatus;
      await order.save();
    }

    return NextResponse.json({
      success: true,
      order: {
        orderId: order.orderId,
        tipId: order.tipId,
        status: order.status,
        providerStatus: order.providerStatus,
        depositTxHash: order.depositTxHash,
        settlementZecTxid: order.settlementZecTxid,
        zecAmount: order.zecAmount,
      },
    });
  } catch (error: any) {
    console.error("[GET /api/intents/status] Error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to check swap status." },
      { status: 500 }
    );
  }
}
