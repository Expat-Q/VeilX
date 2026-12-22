import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/auth";
import { FiatPayoutOrder } from "@/models/FiatPayoutOrder";
import { getPajTransactionStatus } from "@/lib/paj-cash";

/**
 * POST /api/offramp/status
 * Records the broadcasted Zcash shielding txid on the recipient's FiatPayoutOrder.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const orderId = String(body?.orderId || "").trim();
    const shieldTxid = String(body?.shieldTxid || "").trim();

    if (!orderId || !/^[0-9a-fA-F]{64}$/.test(shieldTxid)) {
      return NextResponse.json({ error: "orderId and valid 64-hex shieldTxid are required." }, { status: 400 });
    }

    await connectToDatabase();
    const order = await FiatPayoutOrder.findOne({ orderId, recipientXUserId: user.xUserId });
    if (!order) {
      return NextResponse.json({ error: "Bank payout order not found." }, { status: 404 });
    }

    order.shieldTxid = shieldTxid;
    if (order.status === "INIT" || order.status === "SHIELDING") {
      order.status = "ZEC_BROADCASTED";
    }
    await order.save();

    return NextResponse.json({ success: true, status: order.status, shieldTxid: order.shieldTxid });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Failed to update payout status." }, { status: 500 });
  }
}

/**
 * GET /api/offramp/status?orderId=...
 * Polls Paj Cash v2 GET /pub/v2/transaction/{id} for authoritative NGN bank payout status.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const orderId = req.nextUrl.searchParams.get("orderId");
    if (!orderId) {
      return NextResponse.json({ error: "orderId is required." }, { status: 400 });
    }

    await connectToDatabase();
    const order = await FiatPayoutOrder.findOne({ orderId, recipientXUserId: user.xUserId });
    if (!order) {
      return NextResponse.json({ error: "Bank payout order not found." }, { status: 404 });
    }

    if (order.pajOrderId && !["COMPLETED", "FAILED", "EXPIRED"].includes(order.status)) {
      try {
        const live = await getPajTransactionStatus(order.pajOrderId);
        if (live.normalizedStatus === "COMPLETED") {
          order.status = "COMPLETED";
          order.completedAt = new Date();
          if (live.fiatAmount) order.estimatedNgn = live.fiatAmount;
          await order.save();
        } else if (live.normalizedStatus === "FAILED") {
          order.status = "FAILED";
          await order.save();
        } else if (live.normalizedStatus === "PAJ_PROCESSING" && order.status !== "PAJ_PROCESSING") {
          order.status = "PAJ_PROCESSING";
          await order.save();
        }
      } catch (pollErr) {
        console.warn("[GET /api/offramp/status] Live Paj poll warning:", pollErr);
      }
    }

    return NextResponse.json({
      success: true,
      order: {
        orderId: order.orderId,
        pajOrderId: order.pajOrderId,
        status: order.status,
        estimatedNgn: order.estimatedNgn,
        bankName: order.bankName,
        accountName: order.accountName,
        maskedAccountNumber: order.maskedAccountNumber,
        shieldTxid: order.shieldTxid,
        completedAt: order.completedAt,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Failed to fetch payout status." }, { status: 500 });
  }
}
