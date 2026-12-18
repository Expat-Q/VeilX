"use client";

import React from "react";
import { AlertCircle, CheckCircle2, Clipboard, Loader2, Wallet } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { NetworkMismatchAlert } from "@/components/ui/NetworkMismatchAlert";
import type { ZcashAddressValidationResult } from "@/lib/zcash-address";

export interface PayoutAddressFieldProps {
  value: string;
  onChange: (value: string) => void;
  onAutoFill: () => void;
  isAutoFilling: boolean;
  isMobile: boolean;
  addressValidation: ZcashAddressValidationResult | null;
  label?: string;
}

/**
 * Shared payout address field used by Payment Requests and PayLink Invoices.
 * Keeps feedback concise and jargon-free while still preventing network mismatches.
 */
export function PayoutAddressField({
  value,
  onChange,
  onAutoFill,
  isAutoFilling,
  isMobile,
  addressValidation,
  label = "Payout Address (u1...)",
}: PayoutAddressFieldProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-semibold text-brown-900">{label}</label>
        <button
          type="button"
          onClick={onAutoFill}
          disabled={isAutoFilling}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-butter-100 hover:bg-butter-200 border border-butter-300 text-xs font-semibold text-brown-900 transition-colors cursor-pointer shrink-0 disabled:opacity-60"
        >
          {isMobile ? (
            <>
              <Clipboard className="w-3.5 h-3.5" />
              <span>Paste</span>
            </>
          ) : isAutoFilling ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Detecting...</span>
            </>
          ) : (
            <>
              <Wallet className="w-3.5 h-3.5" />
              <span>Fill from Wallet</span>
            </>
          )}
        </button>
      </div>

      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Paste your Zcash address (u1...)"
        className={`font-mono text-xs ${
          addressValidation
            ? addressValidation.isValid
              ? "border-emerald-400 focus:ring-emerald-400"
              : "border-rose-300 focus:ring-rose-300"
            : ""
        }`}
      />

      {addressValidation?.isNetworkMismatch ? (
        <NetworkMismatchAlert isNetworkMismatch={true} />
      ) : addressValidation?.isValid ? (
        addressValidation.type === "unified" ? (
          <p className="text-[11px] text-emerald-700 font-medium flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Private shielded payout address ready</span>
          </p>
        ) : addressValidation.type === "p2pkh" || addressValidation.type === "p2sh" ? (
          <p className="text-[11px] text-amber-800 font-medium flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>Transparent address — payments appear on the public ledger. Use u1... for privacy.</span>
          </p>
        ) : (
          <p className="text-[11px] text-amber-800 font-medium flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>Please enter a modern u1... Unified Address from ZODL, Zingo!, or Edge.</span>
          </p>
        )
      ) : addressValidation && !addressValidation.isValid && value.trim().length >= 10 ? (
        <p className="text-[11px] text-rose-600 flex items-center gap-1.5 font-medium">
          <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          <span>{addressValidation.error || "Enter a valid Zcash address starting with u1..."}</span>
        </p>
      ) : (
        <p className="text-[11px] text-brown-500">
          Payments settle straight to this address.
        </p>
      )}
    </div>
  );
}
