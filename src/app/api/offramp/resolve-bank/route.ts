import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { resolvePajBankAccount } from "@/lib/paj-cash";

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Sign in with X to verify your bank account." }, { status: 401 });
    }

    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`paj_resolve_${user.xUserId}_${ip}`, { limit: 15, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json({ error: "Too many verification attempts. Please wait a moment." }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const bankCode = String(body?.bankCode || "").trim();
    const accountNumber = String(body?.accountNumber || "").replace(/\D/g, "");

    if (!bankCode || accountNumber.length !== 10) {
      return NextResponse.json(
        { error: "Select a bank and enter a valid 10-digit account number." },
        { status: 400 }
      );
    }

    const resolved = await resolvePajBankAccount(bankCode, accountNumber);
    return NextResponse.json({
      success: true,
      accountName: resolved.accountName,
      accountNumber: resolved.accountNumber,
      bank: resolved.bank,
      bankCode: resolved.bankCode,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Could not verify bank account. Check the number and try again." },
      { status: 400 }
    );
  }
}
