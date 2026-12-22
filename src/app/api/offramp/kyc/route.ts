import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { startPajKycSession, verifyPajKycOtp } from "@/lib/paj-cash";

/**
 * Stateless BVN/NIN WhatsApp OTP KYC proxy for Paj Cash v2.
 * VeilX NEVER logs or stores raw BVN, NIN, or OTP values.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user?.xUserId) {
      return NextResponse.json({ error: "Sign in with X first." }, { status: 401 });
    }

    const ip = getClientIp(req);
    const rl = await rateLimitDistributed(`paj_kyc_${user.xUserId}_${ip}`, { limit: 10, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json({ error: "Too many KYC attempts. Please wait a minute." }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "start") {
      const idNumber = String(body?.idNumber || "").replace(/\D/g, "");
      const idType = body?.idType === "NIN" ? "NIN" : "BVN";
      if (idNumber.length !== 11) {
        return NextResponse.json({ error: `Enter a valid 11-digit ${idType}.` }, { status: 400 });
      }
      // Immutable externalUserId compliant with Paj rules (alphanumeric + underscore, no email/phone)
      const externalUserId = `veilx_u_${user.xUserId}`;
      const result = await startPajKycSession({ externalUserId, idNumber, idType });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === "verify") {
      const sessionId = String(body?.sessionId || "").trim();
      const otp = String(body?.otp || "").trim();
      if (!sessionId || otp.length < 4) {
        return NextResponse.json({ error: "Enter the OTP sent to your WhatsApp." }, { status: 400 });
      }
      const result = await verifyPajKycOtp(sessionId, otp);
      return NextResponse.json({ success: true, ...result });
    }

    return NextResponse.json({ error: "Invalid KYC action." }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "KYC verification failed." },
      { status: 400 }
    );
  }
}
