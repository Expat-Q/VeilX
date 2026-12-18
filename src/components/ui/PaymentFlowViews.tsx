"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { getZcashExplorerUrl, truncateAddress } from "@/lib/utils";

/** Shared compact txid copy + block explorer strip. */
export function TxidRow({ txid, label = "Transaction ID" }: { txid: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="p-3 bg-butter-50/80 border border-butter-200 rounded-2xl flex items-center justify-between gap-2 text-left">
      <div className="min-w-0 flex-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-brown-400 block">
          {label}
        </span>
        <p className="font-mono text-xs text-brown-900 truncate font-semibold">
          {truncateAddress(txid, 12, 10)}
        </p>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(txid);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
          className="p-1.5 rounded-lg hover:bg-white text-brown-700 transition-colors cursor-pointer"
          title="Copy transaction ID"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
        <a
          href={getZcashExplorerUrl(txid)}
          target="_blank"
          rel="noopener noreferrer"
          className="p-1.5 rounded-lg hover:bg-white text-brown-700 transition-colors inline-flex items-center"
          title="View on Explorer"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>
    </div>
  );
}

/** Shared confirming state card after payment broadcast, waiting for 1 block confirmation. */
export function PaymentConfirmingView({ txid }: { txid?: string }) {
  return (
    <div className="p-5 bg-butter-50 border border-butter-200 rounded-3xl space-y-4 text-center">
      <div className="w-12 h-12 bg-amber-100 text-amber-800 rounded-2xl border border-amber-200 mx-auto flex items-center justify-center">
        <Clock className="w-6 h-6 animate-pulse" />
      </div>

      <div className="space-y-1.5">
        <h4 className="text-lg font-bold text-brown-950">Payment Sent</h4>
        <p className="text-xs text-brown-600 max-w-xs mx-auto leading-relaxed">
          Confirming on Zcash (~75 seconds). You can safely close this page — status updates automatically.
        </p>
      </div>

      {txid && <TxidRow txid={txid} />}

      <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-white border border-butter-200 rounded-full text-[11px] text-brown-700 font-medium">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-brown-600 shrink-0" />
        <span>Waiting for network confirmation...</span>
      </div>
    </div>
  );
}

/** Shared collapsible input for pasting a wallet transaction ID manually. */
export function ManualTxidAccordion({
  value,
  onChange,
  onSubmit,
  isSubmitting,
  error,
  buttonLabel = "Confirm Payment",
}: {
  value: string;
  onChange: (val: string) => void;
  onSubmit: () => void;
  isSubmitting: boolean;
  error: string | null;
  buttonLabel?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5 text-left">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className="w-full flex items-center justify-between text-xs font-semibold text-brown-900 hover:text-brown-950 transition-colors cursor-pointer"
      >
        <span>Already paid? Paste transaction ID (txid)</span>
        {isOpen ? (
          <ChevronUp className="w-4 h-4 text-brown-500 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-brown-500 shrink-0" />
        )}
      </button>

      {isOpen && (
        <div className="space-y-2.5 pt-1">
          <input
            type="text"
            placeholder="Paste Zcash transaction ID..."
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="w-full h-10 px-3 bg-white border border-butter-300 rounded-xl font-mono text-xs text-brown-950 placeholder:text-brown-400 focus:outline-none focus:border-brown-900 focus:ring-1 focus:ring-brown-900"
          />
          {error && (
            <p className="text-[11px] text-rose-600 font-medium flex items-center gap-1">
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>{error}</span>
            </p>
          )}
          <Button
            onClick={onSubmit}
            disabled={!value.trim() || isSubmitting}
            isLoading={isSubmitting}
            variant="primary"
            className="w-full h-10 text-xs font-bold cursor-pointer"
          >
            <span>{buttonLabel}</span>
          </Button>
        </div>
      )}
    </div>
  );
}

/** Shared net payout breakdown pill on confirmed receipts. */
export function ConfirmedPayoutBreakdown({ amountZec }: { amountZec: number }) {
  const net = Math.max(0, Math.round((amountZec - 0.0001) * 100000000) / 100000000);
  return (
    <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-1.5 text-xs text-left font-mono">
      <div className="flex justify-between items-center text-brown-600">
        <span>Amount Paid</span>
        <span>{amountZec} ZEC</span>
      </div>
      <div className="flex justify-between items-center text-brown-500 text-[11px]">
        <span>Network Fee</span>
        <span>-0.0001 ZEC</span>
      </div>
      <div className="flex justify-between items-center pt-1.5 border-t border-butter-200 text-emerald-800 font-bold text-xs">
        <span>Net Delivered</span>
        <span>{net} ZEC</span>
      </div>
    </div>
  );
}
