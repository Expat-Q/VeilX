import { NextRequest, NextResponse } from "next/server";
import { swapService } from "@/lib/swap-service";
import { getLiveZecPriceUsd } from "@/lib/server-price";
import { rateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rl = rateLimit(`swap_quote_${ip}`, { limit: 20, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json(
        { error: `RATE_LIMIT_EXCEEDED: Too many quote requests. Please retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { fromTokenId, zecAmount, targetZecAddress, tipId, refundEvmAddress } = body;

    if (!fromTokenId || !zecAmount || !targetZecAddress) {
      return NextResponse.json(
        { error: "fromTokenId, zecAmount, and targetZecAddress are required." },
        { status: 400 }
      );
    }

    const numericAmount = parseFloat(zecAmount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
      return NextResponse.json(
        { error: "Invalid zecAmount. Must be greater than 0." },
        { status: 400 }
      );
    }

    // Derive authoritative price server-side (prevent client price injection)
    const serverZecPrice = await getLiveZecPriceUsd();

    const order = await swapService.createSwapOrder({
      fromTokenId,
      zecAmount: numericAmount,
      targetZecAddress,
      tipId: tipId || undefined,
      zecPriceUsd: serverZecPrice,
      refundEvmAddress: typeof refundEvmAddress === "string" ? refundEvmAddress.trim() : undefined,
    });

    return NextResponse.json({
      success: true,
      order,
    });
  } catch (error: any) {
    console.error("Create swap quote error:", error);
    return NextResponse.json(
      { error: error.message || "Failed to generate cross-chain quote" },
      { status: 500 }
    );
  }
}
