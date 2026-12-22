import { NextResponse } from "next/server";
import { getPajBanks, getPajNgnRate, getPajBusinessFeeBps } from "@/lib/paj-cash";

export async function GET() {
  try {
    if (!process.env.PAJ_API_KEY) {
      return NextResponse.json(
        {
          success: false,
          configured: false,
          error: "Bank cashout (Paj Cash) is not configured in this environment.",
        },
        { status: 503 }
      );
    }

    const [banks, rates] = await Promise.all([getPajBanks(), getPajNgnRate()]);

    return NextResponse.json({
      success: true,
      configured: true,
      banks,
      offRampRateNgnPerUsd: rates.offRampRate,
      businessFeeBps: getPajBusinessFeeBps(),
    });
  } catch (error: any) {
    console.error("[GET /api/offramp/banks] Error:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load Nigerian banks." },
      { status: 500 }
    );
  }
}
