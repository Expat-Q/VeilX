import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { FiatPayoutOrder } from "@/models/FiatPayoutOrder";
import { verifyPajWebhookSignature, normalizePajStatus } from "@/lib/paj-cash";

/**
 * POST /api/webhooks/paj
 * Exempted from browser Origin CSRF in src/middleware.ts; protected by raw-body
 * HMAC-SHA256 verification (X-PAJ-Timestamp + X-PAJ-Signature) with 300s replay guard.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const timestampHeader = req.headers.get("x-paj-timestamp");
    const signatureHeader = req.headers.get("x-paj-signature");

    const check = verifyPajWebhookSignature({
      rawBody,
      timestampHeader,
      signatureHeader,
    });

    if (!check.valid) {
      return NextResponse.json({ error: `INVALID_SIGNATURE: ${check.reason}` }, { status: 401 });
    }

    const payload = JSON.parse(rawBody || "{}");
    const pajOrderId = String(payload?.id || payload?.transactionId || payload?.data?.id || "").trim();
    const referenceId = String(payload?.referenceId || payload?.data?.referenceId || "").trim();
    const rawStatus = String(payload?.status || payload?.data?.status || "");

    if (!pajOrderId && !referenceId) {
      return NextResponse.json({ received: true, ignored: "No order identifier" });
    }

    await connectToDatabase();
    const order = await FiatPayoutOrder.findOne(
      pajOrderId ? { $or: [{ pajOrderId }, { orderId: referenceId }] } : { orderId: referenceId }
    );

    if (!order) {
      return NextResponse.json({ received: true, ignored: "Order not found" });
    }

    const normalized = normalizePajStatus(rawStatus);
    if (normalized === "COMPLETED") {
      order.status = "COMPLETED";
      order.completedAt = new Date();
      if (typeof payload?.fiatAmount === "number") {
        order.estimatedNgn = payload.fiatAmount;
      }
      await order.save();
    } else if (normalized === "FAILED") {
      order.status = "FAILED";
      order.failureReason = String(payload?.reason || payload?.error || "Paj Cash payout failed");
      await order.save();
    } else if (normalized === "PAJ_PROCESSING" && order.status !== "COMPLETED") {
      order.status = "PAJ_PROCESSING";
      await order.save();
    }

    return NextResponse.json({ received: true, orderId: order.orderId, status: order.status });
  } catch (error: any) {
    console.error("[POST /api/webhooks/paj] Error:", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
