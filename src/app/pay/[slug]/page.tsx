"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ShieldCheck,
  Loader2,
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

export default function PayLinkInvoicePage() {
  const params = useParams();
  const slug = params.slug as string;

  const [isLoading, setIsLoading] = useState(true);
  const [isSettling, setIsSettling] = useState(false);
  const [manualTxid, setManualTxid] = useState("");
  const [submittedTxid, setSubmittedTxid] = useState("");
  const [copiedTxid, setCopiedTxid] = useState(false);
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [payMethod, setPayMethod] = useState<"zec" | "cross_chain">("zec");

  const { formatZecToUsd } = useZecPrice();

  const [paylink, setPaylink] = useState<{
    slug: string;
    title: string;
    amountZec: number;
    creatorUsernameSnapshot: string;
    recipientShieldedUa: string;
    escrowDepositAddress?: string;
    status: string;
    paidTxid?: string;
    confirmations?: number;
    forwardTxid?: string;
  } | null>(null);

  useEffect(() => {
    if (!slug) return;
    setIsLoading(true);

    const fetchInvoice = () => {
      fetch(`/api/paylinks/${slug}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.success && data.paylink) {
            setPaylink(data.paylink);
          }
        })
        .catch((e) => console.warn("Fetch paylink:", e))
        .finally(() => setIsLoading(false));
    };

    fetchInvoice();

    // Poll every 3.5 seconds to track confirmation progress on-chain
    const interval = setInterval(() => {
      fetchInvoice();
    }, 3500);

    return () => clearInterval(interval);
  }, [slug]);

  const activeDepositTxid = paylink?.paidTxid || submittedTxid || manualTxid;
  const confs = paylink?.confirmations ?? 0;

  // Invoice is confirmed paid as soon as 1 block confirmation is reached or status is PAID/SETTLED
  const isConfirmedPaid =
    paylink?.status === "PAID" ||
    paylink?.status === "SETTLED" ||
    Boolean(paylink?.forwardTxid) ||
    (Boolean(paylink?.paidTxid) && confs >= 1);

  // Mempool pending: transaction has been broadcasted and detected, waiting for block inclusion
  const isMempoolPending =
    !isConfirmedPaid &&
    (Boolean(activeDepositTxid) || isSettling || paylink?.status === "SETTLING" || paylink?.status === "FORWARD_PENDING");

  const handleManualSettle = async () => {
    const clean = manualTxid.trim();
    if (!clean) return;
    setIsSubmittingManual(true);
    setManualError(null);

    try {
      const res = await fetch(`/api/paylinks/${slug}/settle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paidTxid: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.paylink) {
        setSubmittedTxid(clean);
        setIsSettling(true);
        setPaylink(data.paylink);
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

  if (isLoading) {
    return (
      <div className="min-h-screen bg-butter-100 flex items-center justify-center p-4">
        <div className="flex items-center gap-2 text-brown-900 font-semibold">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>Loading PayLink invoice...</span>
        </div>
      </div>
    );
  }

  if (!paylink) {
    return (
      <div className="min-h-screen bg-butter-100 flex flex-col items-center justify-center p-4 sm:p-6 text-left">
        <div className="w-full max-w-md bg-white border border-butter-300 rounded-[32px] p-6 sm:p-8 shadow-modal text-center space-y-5">
          <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl border border-rose-200 mx-auto flex items-center justify-center">
            <AlertCircle className="w-8 h-8" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-extrabold text-brown-950">PayLink Not Found</h2>
            <p className="text-xs text-brown-600 leading-relaxed">
              This invoice link does not exist, has expired, or may have been removed by its creator.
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

  const invoice = paylink;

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
            <span className="font-extrabold text-sm text-brown-950">VeilX PayLink</span>
          </Link>
          <span className="text-[11px] font-mono font-bold text-brown-900 bg-butter-50 px-2.5 py-0.5 rounded-full border border-butter-300">
            One-Time Invoice
          </span>
        </div>

        {/* ============================================================== */}
        {/* VIEW 1: MEMPOOL DETECTED (0-CONF) AWAITING BLOCK CONFIRMATION  */}
        {/* ============================================================== */}
        {isMempoolPending ? (
          <PaymentConfirmingView txid={activeDepositTxid || undefined} />
        ) : !isConfirmedPaid ? (
          /* ============================================================== */
          /* VIEW 2: UNPAID INVOICE & QR PAYMENT                            */
          /* ============================================================== */
          <div className="space-y-5">
            {/* Invoice Summary */}
            <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5 shadow-subtle">
              <p className="text-xs text-brown-500 font-semibold uppercase tracking-wider">
                Invoice For
              </p>
              <h3 className="text-base font-bold text-brown-950">{invoice.title}</h3>
              <div className="pt-2 flex justify-between items-center border-t border-butter-200">
                <span className="text-xs text-brown-500">
                  To <strong>@{invoice.creatorUsernameSnapshot}</strong>
                </span>
                <div className="text-right">
                  <span className="font-mono font-bold text-xl text-brown-900">
                    {invoice.amountZec} ZEC
                  </span>
                  <span className="block text-[11px] font-mono text-brown-500">
                    ≈ {formatZecToUsd(invoice.amountZec)} USD
                  </span>
                </div>
              </div>
            </div>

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
                entityType="paylink"
                entityId={slug}
                amountZec={invoice.amountZec}
                onSettled={(txid) => {
                  setSubmittedTxid(txid);
                  setIsSettling(true);
                }}
              />
            ) : (
            <>
            {invoice.escrowDepositAddress ? (
              <QRDisplay
                value={buildZip321Uri({
                  address: invoice.escrowDepositAddress,
                  amountZec: invoice.amountZec,
                  memo: invoice.title,
                })}
                address={invoice.escrowDepositAddress}
                amountZec={invoice.amountZec}
                memo={invoice.title}
                onPaymentConfirmed={async (txid) => {
                  try {
                    setSubmittedTxid(txid);
                    setIsSettling(true);
                    const res = await fetch(`/api/paylinks/${slug}/settle`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ paidTxid: txid }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (res.ok && data.success && data.paylink) {
                      setPaylink(data.paylink);
                    }
                  } catch (e: any) {
                    console.warn("Failed to notify server of paylink settlement:", e);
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
              buttonLabel="Confirm Invoice Payment"
            />
            </>
            )}

            <p className="text-[11px] text-brown-500 text-center">
              No VeilX account needed to pay.
            </p>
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
                Paid for &ldquo;{invoice.title}&rdquo; to <strong>@{invoice.creatorUsernameSnapshot}</strong>.
              </p>
            </div>

            {activeDepositTxid && <TxidRow txid={activeDepositTxid} />}

            <ConfirmedPayoutBreakdown amountZec={invoice.amountZec} />

            {/* Downloadable Official Receipt Card */}
            <InvoiceReceiptCard
              type="paylink"
              recipientUsername={invoice.creatorUsernameSnapshot}
              amountZec={invoice.amountZec}
              amountUsd={formatZecToUsd(invoice.amountZec)}
              txid={activeDepositTxid || undefined}
              escrowAddress={invoice.escrowDepositAddress || invoice.recipientShieldedUa}
              memo={invoice.title}
            />

            <Link href="/" className="block pt-2">
              <Button variant="outline" className="w-full cursor-pointer">
                Return to VeilX
              </Button>
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
