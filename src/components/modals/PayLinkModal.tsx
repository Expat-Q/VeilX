"use client";

import React, { useState, useEffect } from "react";
import {
  Copy,
  Check,
  ExternalLink,
  AlertCircle,
  ArrowRight,
} from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AmountInput } from "@/components/ui/AmountInput";
import { PayoutAddressField } from "@/components/ui/PayoutAddressField";
import { connectBrowserWallet, isMobileDevice } from "@/lib/wallet";
import { validateZcashAddressFull } from "@/lib/zcash-address";
import { useZecPrice } from "@/lib/price-service";

export interface PayLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  inline?: boolean;
}

export function PayLinkModal({ isOpen, onClose, inline = false }: PayLinkModalProps) {
  const [title, setTitle] = useState("");
  const [amountZec, setAmountZec] = useState("1.0");
  const [shieldedUa, setShieldedUa] = useState("");
  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [createdPayLink, setCreatedPayLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  useEffect(() => {
    setIsMobile(isMobileDevice());
  }, []);

  const { formatZecToUsd } = useZecPrice();
  const activeZcashNetwork = process.env.NEXT_PUBLIC_ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";
  const addressValidation = shieldedUa.trim() ? validateZcashAddressFull(shieldedUa.trim(), activeZcashNetwork) : null;

  useEffect(() => {
    if (isOpen) {
      fetch("/api/auth/me")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const boundAddr = d?.user?.znsBoundAddress || d?.user?.defaultShieldedAddress;
          if (boundAddr) {
            setShieldedUa((prev) => prev || boundAddr);
          }
        })
        .catch(() => {});
    }
  }, [isOpen]);

  const handleAutoFillWallet = async () => {
    setErrorNotice(null);

    // Mobile UX: 1-tap paste from clipboard rather than failing extension injection
    if (isMobile) {
      try {
        if (!navigator.clipboard?.readText) {
          setErrorNotice("Clipboard access unavailable. Please paste your address manually.");
          return;
        }
        const text = await navigator.clipboard.readText();
        const cleaned = text.trim();
        if (!cleaned) {
          setErrorNotice("Clipboard is empty. Copy your address from your wallet (Zashi, YWallet) first.");
          return;
        }
        setShieldedUa(cleaned);
      } catch (err: any) {
        setErrorNotice("Clipboard permission denied. Please paste your address into the field.");
      }
      return;
    }

    setIsAutoFilling(true);
    try {
      const res = await connectBrowserWallet();
      if (res.address && res.address !== "shielded_connected") {
        setShieldedUa(res.address);
      } else {
        setErrorNotice("Zcash browser wallet not detected or locked. Please paste your address manually.");
      }
    } catch (err: any) {
      setErrorNotice(err.message || "Zcash browser wallet not detected. Please paste your address manually.");
    } finally {
      setIsAutoFilling(false);
    }
  };

  const handleCreatePayLink = async () => {
    if (!title.trim() || !amountZec || !shieldedUa.trim()) return;
    setIsLoading(true);
    setErrorNotice(null);

    try {
      const res = await fetch("/api/paylinks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          amountZec,
          recipientShieldedUa: shieldedUa.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.paylink) {
        setCreatedPayLink(`${window.location.origin}/pay/${data.paylink.slug}`);
      } else {
        setErrorNotice(data.error || "Failed to generate PayLink.");
      }
    } catch (e: any) {
      setErrorNotice(e.message || "Network error. Failed to reach PayLink service.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopy = () => {
    if (!createdPayLink) return;
    navigator.clipboard.writeText(createdPayLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleReset = () => {
    setTitle("");
    setAmountZec("1.0");
    setShieldedUa("");
    setCreatedPayLink(null);
    setErrorNotice(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleReset}
      inline={inline}
      title={createdPayLink ? "PayLink Ready" : "Create PayLink"}
      subtitle={
        createdPayLink
          ? "Share this link to get paid privately"
          : "Generate a shareable ZEC invoice"
      }
    >
      {!createdPayLink ? (
        <div className="space-y-5 text-left">
          {errorNotice && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorNotice}</span>
            </div>
          )}

          <Input
            label="Invoice Title"
            placeholder="e.g. Design Commission"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setErrorNotice(null);
            }}
          />

          <AmountInput
            value={amountZec}
            onChange={(v) => {
              setAmountZec(v);
              setErrorNotice(null);
            }}
            label="Amount (ZEC)"
            error={
              parseFloat(amountZec) > 0 && parseFloat(amountZec) < 0.0002
                ? "Minimum 0.0002 ZEC (covers 0.0001 ZEC network fee)"
                : undefined
            }
          />
          {parseFloat(amountZec) >= 0.0002 && (
            <p className="text-[11px] text-brown-500 -mt-2">
              Includes 0.0001 ZEC network fee
            </p>
          )}

          <PayoutAddressField
            value={shieldedUa}
            onChange={(val) => {
              setShieldedUa(val);
              setErrorNotice(null);
            }}
            onAutoFill={handleAutoFillWallet}
            isAutoFilling={isAutoFilling}
            isMobile={isMobile}
            addressValidation={addressValidation}
          />

          <div className="pt-1">
            <Button
              onClick={handleCreatePayLink}
              disabled={
                !title.trim() ||
                !amountZec ||
                parseFloat(amountZec) < 0.0002 ||
                !shieldedUa.trim() ||
                isLoading ||
                Boolean(addressValidation && !addressValidation.isValid) ||
                Boolean(addressValidation?.isNetworkMismatch) ||
                Boolean(
                  addressValidation &&
                  addressValidation.type !== "unified" &&
                  addressValidation.type !== "p2pkh" &&
                  addressValidation.type !== "p2sh"
                )
              }
              isLoading={isLoading}
              variant="primary"
              className="w-full h-11 text-sm font-semibold gap-2 shadow-subtle"
            >
              <span>{isLoading ? "Generating Link..." : "Create PayLink"}</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-5 text-left pt-1">
          <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-xs font-bold text-brown-900">Live Link Generated</span>
            </div>

            <div className="p-2.5 bg-white rounded-xl border border-butter-200 flex items-center justify-between gap-2">
              <p className="text-xs font-mono text-brown-800 truncate select-all">{createdPayLink}</p>
              <button
                onClick={handleCopy}
                className="p-1.5 rounded-lg hover:bg-butter-100 text-brown-700 transition-colors shrink-0"
                title="Copy Link"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>

            <div className="text-xs text-brown-600 space-y-1">
              <p>
                <strong>Title:</strong> {title}
              </p>
              <p>
                <strong>Amount:</strong> {amountZec} ZEC{" "}
                <span className="font-mono text-brown-500">
                  (≈ {formatZecToUsd(amountZec)} USD)
                </span>
              </p>
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() => window.open(createdPayLink, "_blank")}
              variant="outline"
              className="flex-1 h-10 text-xs font-semibold gap-1.5"
            >
              <span>Open PayLink</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Button>
            <Button onClick={handleReset} variant="primary" className="flex-1 h-10 text-xs font-semibold">
              Done
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
