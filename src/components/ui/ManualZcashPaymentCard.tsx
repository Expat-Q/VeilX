"use client";

import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { truncateAddress } from "@/lib/utils";

export interface ManualZcashPaymentCardProps {
  address: string;
  amountZec?: number | string;
  memo?: string;
  addressLabel?: string;
  className?: string;
}

type CopyField = "address" | "amount" | "memo";

/**
 * Displays copyable destination address, exact ZEC amount, and optional shielded memo
 * so mobile wallets (e.g. ZODL, Edge) that drop deep-link parameters can be filled manually.
 */
export function ManualZcashPaymentCard({
  address,
  amountZec,
  memo,
  addressLabel = "Recipient Address",
  className = "",
}: ManualZcashPaymentCardProps) {
  const [copiedField, setCopiedField] = useState<CopyField | null>(null);

  const handleCopy = (field: CopyField, value: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedField(field);
    setTimeout(() => {
      setCopiedField((curr) => (curr === field ? null : curr));
    }, 1800);
  };

  const amountStr =
    amountZec !== undefined && amountZec !== null && String(amountZec).trim() !== ""
      ? String(amountZec).trim()
      : "";
  const isShieldedAddress =
    address.startsWith("u") || address.startsWith("z");
  const cleanMemo = isShieldedAddress ? memo?.trim() || "" : "";

  return (
    <div
      className={`w-full p-3 bg-butter-50 border border-butter-200 rounded-2xl space-y-2 text-left ${className}`}
    >
      <p className="text-[11px] font-semibold text-brown-600">
        Pay manually in ZODL / Edge / Zingo! (tap to copy each field):
      </p>

      {/* Address Row */}
      <div className="flex items-center justify-between gap-2 p-2 bg-white border border-butter-200 rounded-xl">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-brown-400">
            {addressLabel}
          </p>
          <p className="text-xs font-mono font-medium text-brown-900 truncate">
            {truncateAddress(address, 14, 10)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => handleCopy("address", address)}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-butter-50 hover:bg-butter-100 border border-butter-200 text-[11px] font-semibold text-brown-800 shrink-0 cursor-pointer transition-colors"
          title="Copy full address"
        >
          {copiedField === "address" ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span className="text-emerald-700">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {/* Exact Amount Row */}
      {amountStr && (
        <div className="flex items-center justify-between gap-2 p-2 bg-white border border-butter-200 rounded-xl">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-brown-400">
              Exact Amount
            </p>
            <p className="text-xs font-mono font-bold text-brown-950">
              {amountStr} ZEC
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleCopy("amount", amountStr)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-butter-50 hover:bg-butter-100 border border-butter-200 text-[11px] font-semibold text-brown-800 shrink-0 cursor-pointer transition-colors"
            title="Copy exact amount"
          >
            {copiedField === "amount" ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Required Memo Row */}
      {cleanMemo && (
        <div className="flex items-center justify-between gap-2 p-2 bg-white border border-butter-200 rounded-xl">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-brown-400">
              Required Memo
            </p>
            <p
              className="text-xs font-mono text-brown-900 truncate"
              title={cleanMemo}
            >
              {cleanMemo.length > 36 ? truncateAddress(cleanMemo, 16, 12) : cleanMemo}
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleCopy("memo", cleanMemo)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-butter-50 hover:bg-butter-100 border border-butter-200 text-[11px] font-semibold text-brown-800 shrink-0 cursor-pointer transition-colors"
            title="Copy exact memo"
          >
            {copiedField === "memo" ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
