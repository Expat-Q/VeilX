import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    {
      success: false,
      tokens: [],
      error:
        "SIDESHIFT_RETIRED: Legacy SideShift cross-chain token quotes have been retired in favor of NEAR Confidential Intents.",
    },
    { status: 410 }
  );
}
