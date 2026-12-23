"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  Building2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowRight,
  Search,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/Button";

interface PajBank {
  id: string;
  name: string;
  code: string;
}

interface BankCashoutPanelProps {
  tipId: string;
  netZecAmount: number;
  zecPriceUsd: number;
  onStartBankShielding: (params: {
    pajDepositUa: string;
    pajOrderId: string;
    orderId: string;
    bankName: string;
    accountName: string;
    estimatedNgn: number;
  }) => Promise<void>;
}

export function BankCashoutPanel({
  tipId,
  netZecAmount,
  zecPriceUsd,
  onStartBankShielding,
}: BankCashoutPanelProps) {
  const [banks, setBanks] = useState<PajBank[]>([]);
  const [isLoadingBanks, setIsLoadingBanks] = useState(true);
  const [bankSearch, setBankSearch] = useState("");
  const [showBankList, setShowBankList] = useState(false);
  const [selectedBank, setSelectedBank] = useState<PajBank | null>(null);
  const [accountNumber, setAccountNumber] = useState("");

  const [resolvedName, setResolvedName] = useState<string | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [rateNgnPerUsd, setRateNgnPerUsd] = useState<number>(0);
  const [feeBps, setFeeBps] = useState<number>(75);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Optional inline stateless KYC (only shown if Paj requires BVN/NIN OTP)
  const [kycStep, setKycStep] = useState<"NONE" | "INPUT" | "OTP">("NONE");
  const [kycIdType, setKycIdType] = useState<"BVN" | "NIN">("BVN");
  const [kycIdNumber, setKycIdNumber] = useState("");
  const [kycSessionId, setKycSessionId] = useState("");
  const [kycMaskedPhone, setKycMaskedPhone] = useState("");
  const [kycOtp, setKycOtp] = useState("");

  useEffect(() => {
    let mounted = true;
    setIsLoadingBanks(true);
    fetch("/api/offramp/banks")
      .then((r) => r.json())
      .then((data) => {
        if (!mounted) return;
        if (data.success && Array.isArray(data.banks)) {
          setBanks(data.banks);
          setRateNgnPerUsd(Number(data.offRampRateNgnPerUsd || 0));
          setFeeBps(Number(data.businessFeeBps ?? 75));
          const opay = data.banks.find((b: PajBank) => b.name.toLowerCase().includes("opay"));
          if (opay) setSelectedBank(opay);
        } else {
          setError(data.error || "Bank cashout is temporarily unavailable.");
        }
      })
      .catch(() => {
        if (mounted) setError("Could not load Nigerian banks. Please try again.");
      })
      .finally(() => {
        if (mounted) setIsLoadingBanks(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const filteredBanks = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    if (!q) return banks.slice(0, 40);
    return banks.filter((b) => b.name.toLowerCase().includes(q)).slice(0, 40);
  }, [banks, bankSearch]);

  // Auto-resolve NIP account name when bank + 10 digits are entered
  useEffect(() => {
    const digits = accountNumber.replace(/\D/g, "");
    if (!selectedBank || digits.length !== 10) {
      setResolvedName(null);
      return;
    }

    let cancelled = false;
    setIsResolving(true);
    setError(null);

    fetch("/api/offramp/resolve-bank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankCode: selectedBank.code,
        accountNumber: digits,
      }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, data: d })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok && data.success && data.accountName) {
          setResolvedName(data.accountName);
        } else {
          setResolvedName(null);
          setError(data.error || "Could not verify account number.");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedName(null);
          setError("Bank verification timed out. Try again.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsResolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedBank, accountNumber]);

  const usdEstimate = netZecAmount * (zecPriceUsd > 0 ? zecPriceUsd : 600);
  const feeUsd =
    usdEstimate >= 1 && feeBps > 0
      ? Math.round(Math.min(Math.max(0.01, (usdEstimate * feeBps) / 10000), usdEstimate * 0.25) * 100) / 100
      : 0;
  const netUsd = Math.max(0, usdEstimate - feeUsd);
  const estimatedNgn = rateNgnPerUsd > 0 ? Math.round(netUsd * rateNgnPerUsd) : 0;

  const handleKycStart = async () => {
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/offramp/kyc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", idType: kycIdType, idNumber: kycIdNumber }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not send WhatsApp OTP.");
      }
      setKycSessionId(data.sessionId);
      setKycMaskedPhone(data.maskedPhone || "your WhatsApp");
      setKycStep("OTP");
    } catch (err: any) {
      setError(err?.message || "KYC start failed.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKycVerify = async () => {
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/offramp/kyc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", sessionId: kycSessionId, otp: kycOtp }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "OTP verification failed.");
      }
      setKycStep("NONE");
      setKycIdNumber("");
      setKycOtp("");
      await handleCreateAndShield();
    } catch (err: any) {
      setError(err?.message || "OTP verification failed.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateAndShield = async () => {
    if (!selectedBank || !resolvedName) return;
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/offramp/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipId,
          bankCode: selectedBank.code,
          accountNumber: accountNumber.replace(/\D/g, ""),
          zecUsdPrice: zecPriceUsd,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.order?.pajDepositUa) {
        if (data.kycRequired) {
          setKycStep("INPUT");
          setError("One-time BVN or NIN verification is required for bank payout.");
          return;
        }
        throw new Error(data.error || "Failed to initialize bank payout.");
      }

      await onStartBankShielding({
        pajDepositUa: data.order.pajDepositUa,
        pajOrderId: data.order.pajOrderId,
        orderId: data.order.orderId,
        bankName: data.order.bankName || selectedBank.name,
        accountName: data.order.accountName || resolvedName,
        estimatedNgn: data.order.estimatedNgn || estimatedNgn,
      });
    } catch (err: any) {
      setError(err?.message || "Could not start bank withdrawal.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoadingBanks) {
    return (
      <div className="py-8 flex flex-col items-center justify-center gap-2 text-xs text-brown-500">
        <Loader2 className="w-5 h-5 animate-spin text-brown-700" />
        <span>Loading Nigerian banks & live NGN rate...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4 text-left animate-in fade-in">
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {kycStep === "INPUT" && (
        <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-3">
          <p className="text-xs font-bold text-brown-950">
            Quick Identity Verification
          </p>
          <p className="text-[11px] text-brown-600">
            Sent directly to Paj Cash via WhatsApp OTP. VeilX never stores your BVN or NIN.
          </p>
          <div className="flex gap-2">
            {(["BVN", "NIN"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setKycIdType(t)}
                className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-all ${
                  kycIdType === t
                    ? "bg-brown-900 text-white border-brown-900"
                    : "bg-white text-brown-700 border-butter-300"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <input
            type="text"
            inputMode="numeric"
            maxLength={11}
            value={kycIdNumber}
            onChange={(e) => setKycIdNumber(e.target.value.replace(/\D/g, ""))}
            placeholder={`Enter 11-digit ${kycIdType}`}
            className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl text-sm font-mono text-brown-950"
          />
          <Button
            onClick={handleKycStart}
            disabled={isSubmitting || kycIdNumber.length !== 11}
            variant="primary"
            className="w-full h-11 text-xs font-semibold"
          >
            {isSubmitting ? "Sending WhatsApp OTP..." : "Send WhatsApp OTP"}
          </Button>
        </div>
      )}

      {kycStep === "OTP" && (
        <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-3">
          <p className="text-xs font-bold text-brown-950">
            Enter WhatsApp OTP
          </p>
          <p className="text-[11px] text-brown-600">
            Enter the code sent to {kycMaskedPhone}.
          </p>
          <input
            type="text"
            inputMode="numeric"
            maxLength={8}
            value={kycOtp}
            onChange={(e) => setKycOtp(e.target.value.replace(/\D/g, ""))}
            placeholder="6-digit OTP"
            className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl text-sm font-mono text-brown-950"
          />
          <Button
            onClick={handleKycVerify}
            disabled={isSubmitting || kycOtp.length < 4}
            variant="primary"
            className="w-full h-11 text-xs font-semibold"
          >
            {isSubmitting ? "Verifying..." : "Verify & Continue"}
          </Button>
        </div>
      )}

      {kycStep === "NONE" && (
        <>
          {/* Bank Selector */}
          <div className="space-y-1.5 relative">
            <label className="text-xs font-semibold text-brown-900 block">
              Nigerian Bank
            </label>
            <button
              type="button"
              onClick={() => setShowBankList(!showBankList)}
              className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl flex items-center justify-between text-sm text-brown-950 cursor-pointer"
            >
              <span className="flex items-center gap-2 truncate">
                <Building2 className="w-4 h-4 text-brown-500 shrink-0" />
                <span className="truncate font-medium">
                  {selectedBank ? selectedBank.name : "Select your bank"}
                </span>
              </span>
              <span className="text-xs text-brown-500">Change</span>
            </button>

            {showBankList && (
              <div className="absolute z-40 left-0 right-0 mt-1 bg-white border border-butter-300 rounded-2xl shadow-lg p-2 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-brown-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={bankSearch}
                    onChange={(e) => setBankSearch(e.target.value)}
                    placeholder="Search OPay, GTBank, Kuda..."
                    className="w-full h-9 pl-8 pr-3 bg-butter-50 border border-butter-200 rounded-xl text-xs text-brown-950 focus:outline-none"
                  />
                </div>
                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {filteredBanks.map((b) => (
                    <button
                      key={b.code}
                      type="button"
                      onClick={() => {
                        setSelectedBank(b);
                        setShowBankList(false);
                        setBankSearch("");
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                        selectedBank?.code === b.code
                          ? "bg-brown-900 text-white"
                          : "text-brown-900 hover:bg-butter-50"
                      }`}
                    >
                      {b.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 10-Digit Account Number */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-brown-900 block">
              Account Number
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={10}
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ""))}
              placeholder="10-digit account number"
              className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl text-sm font-mono text-brown-950 placeholder:text-brown-400 focus:outline-none focus:border-brown-900"
            />

            {isResolving && (
              <div className="flex items-center gap-1.5 text-xs text-brown-500 pt-0.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Verifying account name...</span>
              </div>
            )}

            {resolvedName && !isResolving && (
              <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-xs text-emerald-800 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span className="truncate">
                  {resolvedName} · {selectedBank?.name}
                </span>
              </div>
            )}
          </div>

          {/* Clean 3-Row Payout Summary */}
          <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2 text-xs">
            <div className="flex items-center justify-between text-brown-600">
              <span>You withdraw</span>
              <span className="font-mono font-semibold text-brown-950">
                {netZecAmount.toFixed(4)} ZEC
              </span>
            </div>
            <div className="flex items-center justify-between text-brown-600">
              <span>Service fee ({(feeBps / 100).toFixed(2)}%)</span>
              <span className="font-mono font-medium text-brown-900">
                {feeUsd > 0 ? `$${feeUsd.toFixed(2)}` : "$0.00"}
              </span>
            </div>
            <div className="pt-2 border-t border-butter-200 flex items-center justify-between">
              <span className="font-semibold text-brown-900">
                Estimated payout
              </span>
              <span className="font-mono text-base font-extrabold text-emerald-700">
                {estimatedNgn > 0 ? `≈ ₦${estimatedNgn.toLocaleString()}` : "—"}
              </span>
            </div>
            <p className="text-[11px] text-brown-500 flex items-center gap-1.5 pt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Shielded ZEC sent directly to Paj Cash · Rate finalizes on arrival</span>
            </p>
          </div>

          <Button
            onClick={handleCreateAndShield}
            disabled={!selectedBank || !resolvedName || isResolving || isSubmitting || netZecAmount <= 0}
            variant="primary"
            className="w-full h-11 text-sm font-semibold gap-2 shadow-subtle cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Preparing Bank Payout...</span>
              </>
            ) : (
              <>
                <span>
                  {estimatedNgn > 0 && selectedBank
                    ? `Withdraw ≈ ₦${estimatedNgn.toLocaleString()} to ${selectedBank.name}`
                    : "Withdraw to Bank (NGN)"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </Button>
        </>
      )}
    </div>
  );
}
