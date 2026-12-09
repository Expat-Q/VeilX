"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ShieldCheck,
  Check,
  Copy,
  Loader2,
  XCircle,
  Smartphone,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  ExternalLink,
  CheckCircle2,
  Clock,
} from "lucide-react";
import { QRDisplay } from "@/components/ui/QRDisplay";
import { Button } from "@/components/ui/Button";
import { useZecPrice } from "@/lib/price-service";
import { buildZip321Uri } from "@/lib/wallet";
import { InvoiceReceiptCard } from "@/components/ui/InvoiceReceiptCard";
import { getZcashExplorerUrl, truncateAddress } from "@/lib/utils";

export default function RequestDetailsPage() {
  const params = useParams();
  const requestId = params.id as string;

  const [isLoading, setIsLoading] = useState(true);
  const [isSettling, setIsSettling] = useState(false);
  const [isCancelled, setIsCancelled] = useState(false);
  const [isDeclining, setIsDeclining] = useState(false);
  const [declineError, setDeclineError] = useState<string | null>(null);
  const [manualTxid, setManualTxid] = useState("");
  const [submittedTxid, setSubmittedTxid] = useState("");
  const [copiedTxid, setCopiedTxid] = useState(false);
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [showManualHandoff, setShowManualHandoff] = useState(false);
  const [currentUsername, setCurrentUsername] = useState<string | null>(null);
  const [isAuthChecked, setIsAuthChecked] = useState(false);

  const { formatZecToUsd } = useZecPrice();

  const [requestData, setRequestData] = useState<{
    _id: string;
    requesterUsernameSnapshot: string;
    targetUsernameSnapshot: string;
    amountZec: number;
    memo?: string;
    recipientShieldedUa: string;
    escrowDepositAddress?: string;
    status: string;
    paidTxid?: string;
    confirmations?: number;
    forwardTxid?: string;
  } | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user?.xUsername) {
          setCurrentUsername(data.user.xUsername.replace("@", "").toLowerCase());
        }
      })
      .catch(() => {})
      .finally(() => setIsAuthChecked(true));
  }, []);

  useEffect(() => {
    if (!requestId) return;
    setIsLoading(true);

    const fetchRequest = () => {
      fetch(`/api/requests/${requestId}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.success && data.request) {
            setRequestData(data.request);
            if (data.request.status === "CANCELLED") {
              setIsCancelled(true);
            }
          }
        })
        .catch((e) => console.warn("Fetch request error:", e))
        .finally(() => setIsLoading(false));
    };

    fetchRequest();

    // Poll every 3.5 seconds to track confirmation progress on-chain
    const interval = setInterval(() => {
      fetchRequest();
    }, 3500);

    return () => clearInterval(interval);
  }, [requestId]);

  const activeDepositTxid = requestData?.paidTxid || submittedTxid || manualTxid;
  const confs = requestData?.confirmations ?? 0;

  // Request is confirmed paid as soon as 1 block confirmation is reached or status is FULFILLED/PAID/SETTLED
  const isConfirmedPaid =
    requestData?.status === "FULFILLED" ||
    requestData?.status === "PAID" ||
    requestData?.status === "SETTLED" ||
    Boolean(requestData?.forwardTxid) ||
    (Boolean(requestData?.paidTxid) && confs >= 1);

  // Mempool pending: payment has been broadcasted and detected, waiting for block inclusion
  const isMempoolPending =
    !isConfirmedPaid &&
    !isCancelled &&
    (Boolean(activeDepositTxid) || isSettling || requestData?.status === "SETTLING" || requestData?.status === "FORWARD_PENDING");

  const handleManualSettle = async () => {
    const clean = manualTxid.trim();
    if (!clean) return;
    setIsSubmittingManual(true);
    setManualError(null);

    try {
      const res = await fetch(`/api/requests/${requestId}/settle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paidTxid: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.request) {
        setSubmittedTxid(clean);
        setIsSettling(true);
        setRequestData(data.request);
      } else {
        setSubmittedTxid("");
        setIsSettling(false);
        setManualError(data.error || "Failed to record transaction. Please verify your txid.");
      }
    } catch (e: any) {
      console.warn("Manual settle submit error:", e);
      setSubmittedTxid("");
      setIsSettling(false);
      setManualError("Network error. Please try again.");
    } finally {
      setIsSubmittingManual(false);
    }
  };

  const handleDecline = async () => {
    if (!confirm("Are you sure you want to decline this payment request?")) return;
    setIsDeclining(true);
    setDeclineError(null);
    try {
      const res = await fetch(`/api/requests/${requestId}/reject`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIsCancelled(true);
      } else {
        setDeclineError(data.error || "Failed to decline request");
      }
    } catch (e: any) {
      setDeclineError(e.message || "Network error");
    } finally {
      setIsDeclining(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-butter-100 flex items-center justify-center p-4">
        <div className="flex items-center gap-2 text-brown-900 font-semibold">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>Loading payment request...</span>
        </div>
      </div>
    );
  }

  if (!requestData) {
    return (
      <div className="min-h-screen bg-butter-100 flex flex-col items-center justify-center p-4 sm:p-6 text-left">
        <div className="w-full max-w-md bg-white border border-butter-300 rounded-[32px] p-6 sm:p-8 shadow-modal text-center space-y-5">
          <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl border border-rose-200 mx-auto flex items-center justify-center">
            <AlertCircle className="w-8 h-8" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-extrabold text-brown-950">Request Not Found</h2>
            <p className="text-xs text-brown-600 leading-relaxed">
              This payment request does not exist, has expired, or may have been cancelled.
            </p>
          </div>
          <Link
            href="/"
            className="inline-flex items-center justify-center w-full py-3 px-4 rounded-full bg-brown-900 text-white font-bold text-xs hover:bg-brown-950 transition-all shadow-subtle"
          >
            Return to VeilX Home
          </Link>
        </div>
      </div>
    );
  }

  const request = requestData;

  const normalizedTarget = request.targetUsernameSnapshot?.replace("@", "").toLowerCase();
  const normalizedRequester = request.requesterUsernameSnapshot?.replace("@", "").toLowerCase();
  const isTargetUser = Boolean(currentUsername && currentUsername === normalizedTarget);
  const canCancelRequest = Boolean(
    currentUsername && (currentUsername === normalizedTarget || currentUsername === normalizedRequester)
  );

  return (
    <div className="min-h-screen bg-butter-100 flex flex-col items-center justify-center p-4 sm:p-6 text-left">
      <div className="w-full max-w-md bg-white border border-butter-300 rounded-[32px] p-6 sm:p-7 shadow-modal space-y-6">
        {/* Top Header */}
        <div className="flex items-center justify-between pb-4 border-b border-butter-200">
          <Link
            href="/"
            className="flex items-center gap-2 text-xs font-bold text-brown-950 hover:text-brown-700 transition-all"
          >
            <img
              src="/VeilX_logo.png"
              alt="VeilX Logo"
              className="w-7 h-7 rounded-lg object-contain bg-white border border-butter-300 p-0.5"
            />
            <span className="font-extrabold text-sm text-brown-950">VeilX Request</span>
          </Link>
          <span className="text-[11px] font-mono font-bold text-brown-900 bg-butter-50 px-2.5 py-0.5 rounded-full border border-butter-300">
            Payment Request
          </span>
        </div>

        {/* View 0: Cancelled View */}
        {isCancelled ? (
          <div className="p-6 bg-butter-50 border border-butter-300 rounded-3xl space-y-4 text-center shadow-subtle">
            <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl border border-rose-200 mx-auto flex items-center justify-center shadow-sm">
              <XCircle className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <h4 className="text-lg font-bold text-brown-950">Request Declined / Cancelled</h4>
              <p className="text-xs text-brown-600 max-w-sm mx-auto leading-relaxed">
                This payment request has been cancelled and can no longer receive funds.
              </p>
            </div>
            <Link href="/" className="block pt-2">
              <Button variant="outline" className="w-full cursor-pointer">
                Go to VeilX Home
              </Button>
            </Link>
          </div>
        ) : isMempoolPending ? (
          /* ============================================================== */
          /* VIEW 1: MEMPOOL DETECTED (0-CONF) AWAITING BLOCK CONFIRMATION  */
          /* ============================================================== */
          <div className="space-y-5 animate-in fade-in zoom-in-95">
            <div className="p-5 bg-butter-50 border border-butter-300 rounded-3xl space-y-4 text-center shadow-subtle">
              <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-amber-400/20 animate-ping" />
                <div className="w-14 h-14 bg-amber-100 text-amber-900 rounded-2xl border border-amber-300 flex items-center justify-center shadow-sm">
                  <Clock className="w-7 h-7 text-amber-700 animate-pulse" />
                </div>
              </div>

              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold mb-1">
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  <span>Mempool Detected (0 / 1 Confirmations)</span>
                </div>
                <h4 className="text-lg font-bold text-brown-950">
                  Payment Broadcasted!
                </h4>
                <p className="text-xs text-brown-600 max-w-sm mx-auto leading-relaxed">
                  Your transaction has been detected on the Zcash network and is waiting to be mined into the next block (~75 seconds).
                </p>
              </div>

              {/* Deposit TxID Display */}
              {activeDepositTxid && (
                <div className="p-3.5 bg-white border border-butter-200 rounded-2xl space-y-1 text-left shadow-subtle">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brown-400">
                      Transaction Hash (txid)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(activeDepositTxid);
                          setCopiedTxid(true);
                          setTimeout(() => setCopiedTxid(false), 2000);
                        }}
                        className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        {copiedTxid ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedTxid ? "Copied" : "Copy"}</span>
                      </button>
                      <a
                        href={getZcashExplorerUrl(activeDepositTxid)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 flex items-center gap-1 transition-colors"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Explorer</span>
                      </a>
                    </div>
                  </div>
                  <p className="font-mono text-xs text-brown-900 truncate font-semibold">
                    {activeDepositTxid}
                  </p>
                </div>
              )}

              {/* Safe Exit Notice */}
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-start gap-2.5 text-xs text-emerald-950 text-left">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <span className="font-bold text-emerald-950">Safe to close this window</span>
                  <p className="text-[11px] text-emerald-800 leading-relaxed">
                    Your payment was successfully submitted. The requester&apos;s invoice will automatically mark as fulfilled once the transaction is included in a block.
                  </p>
                </div>
              </div>

              {/* Live Polling Sync Pill */}
              <div className="p-2.5 bg-butter-100/60 border border-butter-200 rounded-xl flex items-center justify-center gap-2 text-[11px] text-brown-700 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-brown-600 shrink-0" />
                <span>Monitoring Zcash blockchain for confirmation...</span>
              </div>
            </div>
          </div>
        ) : !isConfirmedPaid ? (
          /* ============================================================== */
          /* VIEW 2: UNPAID REQUEST & QR PAYMENT                            */
          /* ============================================================== */
          <div className="space-y-5">
            {/* Request Summary */}
            <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-2 shadow-subtle">
              <p className="text-xs text-brown-500 font-semibold uppercase tracking-wider">
                Requested By
              </p>
              <div className="flex justify-between items-center">
                <h3 className="text-base font-bold text-brown-950">@{request.requesterUsernameSnapshot}</h3>
                <span className="text-xs text-brown-500">
                  To: <strong>@{request.targetUsernameSnapshot}</strong>
                </span>
              </div>
              {request.memo && (
                <p className="text-xs text-brown-700 italic border-l-2 border-butter-400 pl-2 py-0.5">
                  &ldquo;{request.memo}&rdquo;
                </p>
              )}
              <div className="pt-2 flex justify-between items-center border-t border-butter-200">
                <span className="text-xs text-brown-500">Amount Due:</span>
                <div className="text-right">
                  <span className="font-mono font-bold text-xl text-brown-900">
                    {request.amountZec} ZEC
                  </span>
                  <span className="block text-[11px] font-mono text-brown-500">
                    ≈ {formatZecToUsd(request.amountZec)} USD
                  </span>
                </div>
              </div>
            </div>

            {/* Payment Gate: Only the designated target (@targetUsernameSnapshot) can view deposit details and pay */}
            {!isAuthChecked ? (
              <div className="p-6 bg-butter-50 border border-butter-200 rounded-2xl flex items-center justify-center gap-2 text-xs text-brown-700 font-semibold">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Verifying recipient session...</span>
              </div>
            ) : !currentUsername ? (
              <div className="p-5 bg-butter-50 border border-butter-300 rounded-2xl space-y-3 text-center shadow-subtle">
                <div className="w-10 h-10 bg-white border border-butter-300 rounded-xl mx-auto flex items-center justify-center text-brown-900">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-brown-950">
                    Sign in to Pay This Request
                  </h4>
                  <p className="text-xs text-brown-600 leading-relaxed">
                    This payment request is addressed exclusively to <strong>@{request.targetUsernameSnapshot}</strong>. Sign in with 𝕏 to verify your identity and access payment details.
                  </p>
                </div>
                <a
                  href="/api/auth/twitter"
                  className="inline-flex items-center justify-center w-full py-2.5 px-4 rounded-full bg-brown-900 text-white font-bold text-xs hover:bg-brown-950 transition-all shadow-subtle"
                >
                  Sign in with 𝕏 as @{request.targetUsernameSnapshot}
                </a>
              </div>
            ) : !isTargetUser ? (
              <div className="p-5 bg-amber-50/70 border border-amber-200 rounded-2xl space-y-2 text-center shadow-subtle">
                <div className="w-10 h-10 bg-amber-100 border border-amber-300 rounded-xl mx-auto flex items-center justify-center text-amber-800">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <h4 className="text-sm font-bold text-brown-950">
                  Restricted Payment Request
                </h4>
                <p className="text-xs text-brown-700 leading-relaxed">
                  Only <strong>@{request.targetUsernameSnapshot}</strong> can view the escrow deposit address and fulfill this request. You are currently signed in as <strong>@{currentUsername}</strong>.
                </p>
              </div>
            ) : (
              <>
                {/* QR Payment Handoff */}
                <div className="p-3 bg-emerald-50/80 border border-emerald-200 rounded-2xl flex items-start gap-2.5 text-xs text-emerald-950 text-left mb-3 shadow-subtle">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-bold text-emerald-900">🛡️ Escrow Deposit Address</span>
                    <p className="text-[11px] text-emerald-800 leading-relaxed">
                      Scan using your mobile Zcash wallet (Zashi, YWallet, or Noir). Your payment is held in an isolated single-use escrow deposit address before shielded disbursement.
                    </p>
                  </div>
                </div>

                {request.escrowDepositAddress ? (
                  <QRDisplay
                    value={buildZip321Uri({
                      address: request.escrowDepositAddress,
                      amountZec: request.amountZec,
                      memo: request.memo || `VeilX Payment Request #${requestId}`,
                    })}
                    address={request.escrowDepositAddress}
                    amountZec={request.amountZec}
                    memo={request.memo}
                    onPaymentConfirmed={async (txid) => {
                      try {
                        setSubmittedTxid(txid);
                        setIsSettling(true);
                        const res = await fetch(`/api/requests/${requestId}/settle`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ paidTxid: txid }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (res.ok && data.success && data.request) {
                          setRequestData(data.request);
                        }
                      } catch (e: any) {
                        console.warn("Failed to notify server of request settlement:", e);
                      }
                    }}
                  />
                ) : (
                  <div className="p-8 bg-butter-50 border border-butter-200 rounded-2xl flex flex-col items-center justify-center text-center space-y-3">
                    <Loader2 className="w-8 h-8 animate-spin text-brown-700" />
                    <div className="space-y-1">
                      <p className="text-xs font-bold text-brown-950">Generating Escrow Deposit Address...</p>
                      <p className="text-[11px] text-brown-500">Deriving unique deterministic escrow deposit address for this request.</p>
                    </div>
                  </div>
                )}

                {/* Mobile Receipt Handoff Accordion */}
                <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5 text-left shadow-subtle">
                  <button
                    type="button"
                    onClick={() => setShowManualHandoff(!showManualHandoff)}
                    className="w-full flex items-center justify-between text-xs font-bold text-brown-900 hover:text-brown-950 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5 text-brown-600" />
                      <span>Paid using Mobile Wallet (Zashi / YWallet / Zingo!)?</span>
                    </div>
                    {showManualHandoff ? (
                      <ChevronUp className="w-4 h-4 text-brown-500" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-brown-500" />
                    )}
                  </button>

                  {showManualHandoff && (
                    <div className="space-y-2.5 pt-1 animate-in fade-in">
                      <p className="text-[11px] text-brown-600 leading-relaxed">
                        Paste the 64-character transaction hash (txid) from your wallet to verify and complete this request on-chain:
                      </p>

                      <div className="space-y-1.5">
                        <input
                          type="text"
                          placeholder="e.g. 8f4a2c91834... (Transaction Hash)"
                          value={manualTxid}
                          onChange={(e) => {
                            setManualTxid(e.target.value);
                            setManualError(null);
                          }}
                          className="w-full h-10 px-3 bg-white border border-butter-300 rounded-xl font-mono text-xs text-brown-950 placeholder:text-brown-400 focus:outline-none focus:border-brown-900 focus:ring-1 focus:ring-brown-900"
                        />
                        {manualError && (
                          <p className="text-[11px] text-rose-600 font-medium flex items-center gap-1">
                            <AlertCircle className="w-3 h-3 shrink-0" />
                            <span>{manualError}</span>
                          </p>
                        )}
                      </div>

                      <Button
                        onClick={handleManualSettle}
                        disabled={!manualTxid.trim() || isSubmittingManual}
                        isLoading={isSubmittingManual}
                        variant="primary"
                        className="w-full h-9 text-xs font-bold cursor-pointer"
                      >
                        <span>Verify & Settle Request</span>
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Decline Option — only visible to the requester or designated target */}
            {canCancelRequest && (
              <div className="pt-1 text-center">
                <Button
                  onClick={handleDecline}
                  variant="ghost"
                  className="w-full text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 h-9 cursor-pointer"
                  isLoading={isDeclining}
                >
                  Decline / Cancel Request
                </Button>
                {declineError && (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">{declineError}</p>
                )}
              </div>
            )}
          </div>
        ) : (
          /* ========================================================== */
          /* VIEW 3: VERIFIED RECEIPT SCREEN (ON CONFIRMED SETTLED)     */
          /* ========================================================== */
          <div className="py-2 text-center space-y-4 animate-in fade-in zoom-in-95">
            <div className="w-14 h-14 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-200 mx-auto flex items-center justify-center shadow-subtle">
              <ShieldCheck className="w-8 h-8" />
            </div>

            <div className="space-y-1">
              <h4 className="text-xl font-bold text-brown-950">
                Payment Confirmed! Receipt Generated
              </h4>
              <p className="text-xs text-brown-500 max-w-xs mx-auto">
                Payment sent to <strong>@{request.requesterUsernameSnapshot}</strong>.
              </p>
            </div>

            {/* Deposit TxID Card */}
            {activeDepositTxid && (
              <div className="p-2.5 bg-butter-50/80 rounded-xl border border-butter-200 text-left text-xs flex items-center justify-between gap-2 shadow-subtle">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-brown-400 block">
                    Deposit Transaction Hash (txid)
                  </span>
                  <p className="font-mono text-xs text-brown-900 truncate font-semibold">
                    {truncateAddress(activeDepositTxid, 12, 10)}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(activeDepositTxid);
                      setCopiedTxid(true);
                      setTimeout(() => setCopiedTxid(false), 2000);
                    }}
                    className="p-1.5 rounded-lg hover:bg-butter-100 text-brown-700 transition-colors cursor-pointer"
                    title="Copy Txid"
                  >
                    {copiedTxid ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <a
                    href={getZcashExplorerUrl(activeDepositTxid)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-lg hover:bg-butter-100 text-brown-700 transition-colors inline-flex items-center"
                    title="View on Zcash Block Explorer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            )}

            {/* Payout Breakdown Pill */}
            <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-1.5 text-xs text-left shadow-subtle font-mono">
              <div className="flex justify-between items-center text-brown-600">
                <span>Amount Paid:</span>
                <span>{request.amountZec} ZEC</span>
              </div>
              <div className="flex justify-between items-center text-brown-500 text-[11px]">
                <span>Zcash Miner Fee:</span>
                <span>-0.0001 ZEC</span>
              </div>
              <div className="flex justify-between items-center pt-1 border-t border-butter-200 text-emerald-800 font-bold text-xs">
                <span>Net Delivered to Escrow:</span>
                <span>{Math.max(0, Math.round((request.amountZec - 0.0001) * 100000000) / 100000000)} ZEC</span>
              </div>
            </div>

            {/* Downloadable Official Receipt Card */}
            <InvoiceReceiptCard
              type="request"
              recipientUsername={request.requesterUsernameSnapshot}
              amountZec={request.amountZec}
              amountUsd={formatZecToUsd(request.amountZec)}
              txid={activeDepositTxid || undefined}
              escrowAddress={request.escrowDepositAddress || request.recipientShieldedUa}
              memo={request.memo}
              payerUsername={request.targetUsernameSnapshot}
            />

            <Link href="/" className="block pt-2">
              <Button variant="outline" className="w-full cursor-pointer">
                Go to VeilX Home
              </Button>
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
