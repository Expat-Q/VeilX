import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { defaultPayoutEngine } from "@/lib/payout-engine";

/**
 * Durable Claim Intent Status Endpoint (SEC-08)
 * Allows authenticated claimants to poll accurate payout state:
 * QUEUED -> PROCESSING -> BROADCASTED -> CONFIRMING -> CONFIRMED
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { intentId: string } }
) {
  try {
    const user = await getCurrentUser();
    if (!user || !user.xUserId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const intent = await defaultPayoutEngine.getIntent(params.intentId);
    if (!intent) {
      return NextResponse.json({ error: "Payout intent not found." }, { status: 404 });
    }

    if (intent.claimantXUserId !== user.xUserId) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    return NextResponse.json({
      success: true,
      intent: {
        intentId: intent.intentId,
        entityType: intent.entityType,
        entityId: intent.entityId,
        status: intent.status,
        broadcastTxid: intent.broadcastTxid,
        confirmations: intent.confirmations,
        attemptCount: intent.attemptCount,
        lastError: intent.lastError,
        updatedAt: intent.updatedAt,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to query payout intent status" },
      { status: 500 }
    );
  }
}
