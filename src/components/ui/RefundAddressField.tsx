"use client";

import React, { useState, useEffect } from "react";
import { RotateCcw, CheckCircle2, AlertCircle, Pencil } from "lucide-react";
import { truncateAddress } from "@/lib/utils";

const STORAGE_KEY = "veilx_saved_evm_refund_address";

export function getSavedRefundAddress(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function isValidEvmAddress(addr: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test((addr || "").trim());
}

interface RefundAddressFieldProps {
  value: string;
  onChange: (addr: string) => void;
  connectedWalletAddress?: string | null;
  tokenSymbol: string;
  networkName: string;
}

export function RefundAddressField({
  value,
  onChange,
  connectedWalletAddress,
  tokenSymbol,
  networkName,
}: RefundAddressFieldProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [remember, setRemember] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Hydrate remembered address if no value set yet
  useEffect(() => {
    if (!value) {
      const saved = getSavedRefundAddress();
      if (saved && isValidEvmAddress(saved)) {
        onChange(saved);
        setDraft(saved);
        setRemember(true);
      } else if (connectedWalletAddress && isValidEvmAddress(connectedWalletAddress)) {
        onChange(connectedWalletAddress);
        setDraft(connectedWalletAddress);
      }
    }
  }, [connectedWalletAddress]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleSave = () => {
    const clean = draft.trim();
    if (!isValidEvmAddress(clean)) {
      setErr(`Enter a valid 0x ${networkName} address for refunds.`);
      return;
    }
    setErr(null);
    onChange(clean);
    if (typeof window !== "undefined") {
      try {
        if (remember) {
          window.localStorage.setItem(STORAGE_KEY, clean);
        } else {
          window.localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
    setIsEditing(false);
  };

  if (!isEditing && value && isValidEvmAddress(value)) {
    return (
      <div className="px-3 py-2.5 bg-butter-50 border border-butter-200 rounded-2xl flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <RotateCcw className="w-3.5 h-3.5 text-brown-500 shrink-0" />
          <div className="min-w-0">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-brown-500 block">
              Refund Address ({networkName})
            </span>
            <span className="font-mono font-semibold text-brown-950 truncate block">
              {truncateAddress(value, 8, 6)}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setIsEditing(true)}
          className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-butter-100 transition-all shrink-0 cursor-pointer"
        >
          <Pencil className="w-3 h-3" />
          <span>Edit</span>
        </button>
      </div>
    );
  }

  return (
    <div className="p-3.5 bg-butter-50 border border-butter-300 rounded-2xl space-y-2.5 text-left">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-brown-950 flex items-center gap-1.5">
          <RotateCcw className="w-3.5 h-3.5 text-brown-600" />
          <span>{tokenSymbol} Refund Address</span>
        </span>
        {connectedWalletAddress && isValidEvmAddress(connectedWalletAddress) && draft !== connectedWalletAddress && (
          <button
            type="button"
            onClick={() => {
              setDraft(connectedWalletAddress);
              setErr(null);
            }}
            className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 underline cursor-pointer"
          >
            Use Connected Wallet
          </button>
        )}
      </div>

      <input
        type="text"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setErr(null);
          if (isValidEvmAddress(e.target.value)) {
            onChange(e.target.value.trim());
          }
        }}
        placeholder={`0x... (${networkName} address)`}
        className="w-full h-10 px-3 bg-white border border-butter-300 rounded-xl text-xs font-mono text-brown-950 placeholder:text-brown-400 focus:outline-none focus:border-brown-900"
      />

      <p className="text-[11px] text-brown-600 leading-relaxed">
        If the swap fails or the rate moves past slippage, you&apos;ll be refunded in{" "}
        <strong>{tokenSymbol}</strong> on <strong>{networkName}</strong>, minus network fees.
      </p>

      {err && (
        <p className="text-[11px] text-rose-600 font-medium flex items-center gap-1">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{err}</span>
        </p>
      )}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <label className="flex items-center gap-2 text-[11px] text-brown-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="rounded border-butter-400 accent-brown-900"
          />
          <span>Remember this address for refunds</span>
        </label>

        {isEditing && (
          <button
            type="button"
            onClick={handleSave}
            className="px-3 py-1.5 bg-brown-900 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <CheckCircle2 className="w-3 h-3" />
            <span>Save</span>
          </button>
        )}
      </div>
    </div>
  );
}
