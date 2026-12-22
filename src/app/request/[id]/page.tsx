"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ShieldCheck,
  Loader2,
  XCircle,
  AlertCircle,
  ArrowRightLeft,
} from "lucide-react";
import { QRDisplay } from "@/components/ui/QRDisplay";
import { Button } from "@/components/ui/Button";
import { CrossChainPayPanel } from "@/components/ui/CrossChainPayPanel";
import { ZcashLogo } from "@/components/ui/CryptoLogos";
import {
  ConfirmedPayoutBreakdown,
  ManualTxidAccordion,
  PaymentConfirmingView,
  TxidRow,
} from "@/components/ui/PaymentFlowViews";
import { useZecPrice } from "@/lib/price-service";
import { buildZip321Uri } from "@/lib/wallet";
import { InvoiceReceiptCard } from "@/components/ui/InvoiceReceiptCard";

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
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [payMethod, setPayMethod] = useState<"zec" | "cross_chain">("zec");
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
          <PaymentConfirmingView txid={activeDepositTxid || undefined} />
        ) : !isConfirmedPaid ? (
          /* ============================================================== */
          /* VIEW 2: UNPAID REQUEST & QR PAYMENT                            */
          /* ============================================================== */
          <div className="space-y-5">
            {/* Request Summary */}
            <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5 shadow-subtle">
              <p className="text-xs text-brown-500 font-semibold uppercase tracking-wider">
                Requested By
              </p>
              <div className="flex justify-between items-center">
                <h3 className="text-base font-bold text-brown-950">@{request.requesterUsernameSnapshot}</h3>
                <span className="text-xs text-brown-500">
                  To <strong>@{request.targetUsernameSnapshot}</strong>
                </span>
              </div>
              {request.memo && (
                <p className="text-xs text-brown-700 italic border-l-2 border-butter-400 pl-2 py-0.5">
                  &ldquo;{request.memo}&rdquo;
                </p>
              )}
              <div className="pt-2 flex justify-between items-center border-t border-butter-200">
                <span className="text-xs text-brown-500">Amount Due</span>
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
                <span>Checking session...</span>
              </div>
            ) : !currentUsername ? (
              <div className="p-5 bg-butter-50 border border-butter-300 rounded-2xl space-y-3 text-center shadow-subtle">
                <div className="w-10 h-10 bg-white border border-butter-300 rounded-xl mx-auto flex items-center justify-center text-brown-900">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-brown-950">
                    Sign in to Pay
                  </h4>
                  <p className="text-xs text-brown-600 leading-relaxed">
                    This request is for <strong>@{request.targetUsernameSnapshot}</strong>. Sign in with 𝕏 to continue.
                  </p>
                </div>
                <a
                  href="/api/auth/twitter"
                  className="inline-flex items-center justify-center w-full py-2.5 px-4 rounded-full bg-brown-900 text-white font-bold text-xs hover:bg-brown-950 transition-all shadow-subtle"
                >
                  Sign in with 𝕏
                </a>
              </div>
            ) : !isTargetUser ? (
              <div className="p-5 bg-amber-50/70 border border-amber-200 rounded-2xl space-y-2 text-center shadow-subtle">
                <div className="w-10 h-10 bg-amber-100 border border-amber-300 rounded-xl mx-auto flex items-center justify-center text-amber-800">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <h4 className="text-sm font-bold text-brown-950">
                  Private Request
                </h4>
                <p className="text-xs text-brown-700 leading-relaxed">
                  Only <strong>@{request.targetUsernameSnapshot}</strong> can pay this request. You are signed in as <strong>@{currentUsername}</strong>.
                </p>
              </div>
            ) : (
              <>
                {/* Currency Switcher: ZEC vs Cross-Chain */}
                <div className="grid grid-cols-2 gap-2 p-1 bg-butter-50 border border-butter-200 rounded-2xl">
                  <button
                    type="button"
                    onClick={() => setPayMethod("zec")}
                    className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                      payMethod === "zec"
                        ? "bg-brown-900 text-white shadow-subtle"
                        : "text-brown-700 hover:bg-butter-100"
                    }`}
                  >
                    <ZcashLogo className="w-4 h-4 shrink-0" />
                    <span>ZEC</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayMethod("cross_chain")}
                    className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                      payMethod === "cross_chain"
                        ? "bg-brown-900 text-white shadow-subtle"
                        : "text-brown-700 hover:bg-butter-100"
                    }`}
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                    <span>Cross-Chain</span>
                  </button>
                </div>

                {payMethod === "cross_chain" ? (
                  <CrossChainPayPanel
                    entityType="request"
                    entityId={requestId}
                    amountZec={request.amountZec}
                    onSettled={(txid) => {
                      setSubmittedTxid(txid);
                      setIsSettling(true);
                    }}
                  />
                ) : (
                  <>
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
                      <div className="p-8 bg-butter-50 border border-butter-200 rounded-2xl flex flex-col items-center justify-center text-center space-y-2.5">
                        <Loader2 className="w-6 h-6 animate-spin text-brown-700" />
                        <p className="text-xs font-semibold text-brown-900">Preparing payment details...</p>
                      </div>
                    )}

                    <ManualTxidAccordion
                      value={manualTxid}
                      onChange={(val) => {
                        setManualTxid(val);
                        setManualError(null);
                      }}
                      onSubmit={handleManualSettle}
                      isSubmitting={isSubmittingManual}
                      error={manualError}
                      buttonLabel="Confirm Payment"
                    />
                  </>
                )}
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
                Payment Confirmed
              </h4>
              <p className="text-xs text-brown-500 max-w-xs mx-auto">
                Payment sent to <strong>@{request.requesterUsernameSnapshot}</strong>.
              </p>
            </div>

            {activeDepositTxid && <TxidRow txid={activeDepositTxid} />}

            <ConfirmedPayoutBreakdown amountZec={request.amountZec} />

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
