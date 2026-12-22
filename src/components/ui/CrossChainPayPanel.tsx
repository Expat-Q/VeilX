"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  ShieldCheck,
  AlertCircle,
  Loader2,
  CheckCircle2,
  ArrowRight,
  ExternalLink,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/Button";
import { EvmAssetDropdown } from "@/components/ui/EvmAssetDropdown";
import { EvmWalletCard } from "@/components/ui/EvmWalletCard";
import { RefundAddressField, isValidEvmAddress } from "@/components/ui/RefundAddressField";
import { SUPPORTED_SWAP_TOKENS, SwapOrder } from "@/types/swap";
import {
  connectInjectedWallet,
  getEvmExplorerTxUrl,
  hasInjectedProvider,
  sendEvmPayment,
} from "@/lib/evm-wallet";
import { truncateAddress } from "@/lib/utils";

interface CrossChainPayPanelProps {
  entityType: "request" | "paylink";
  entityId: string;
  amountZec: number;
  onSettled: (settlementZecTxid: string) => void;
}

export function CrossChainPayPanel({
  entityType,
  entityId,
  amountZec,
  onSettled,
}: CrossChainPayPanelProps) {
  const [selectedTokenId, setSelectedTokenId] = useState<string>("usdt-bsc");
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [refundAddress, setRefundAddress] = useState<string>("");

  const [liveQuote, setLiveQuote] = useState<{
    amountInFormatted: string;
    amountInUsd: number;
    amountOutZec: number;
    amountOutUsd: number;
    appFeeBps: number;
    timeEstimateSeconds: number;
  } | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [order, setOrder] = useState<SwapOrder | null>(null);
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [isSendingTx, setIsSendingTx] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [statusStep, setStatusStep] = useState<"IDLE" | "READY" | "CONVERTING" | "SETTLED">("IDLE");
  const [showQr, setShowQr] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const selectedToken =
    SUPPORTED_SWAP_TOKENS.find((t) => t.id === selectedTokenId) || SUPPORTED_SWAP_TOKENS[0];

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  // Fetch live EXACT_OUTPUT quote whenever token changes
  useEffect(() => {
    if (order) return;
    const controller = new AbortController();
    setIsLoadingQuote(true);
    setQuoteError(null);

    fetch("/api/intents/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        entityType,
        entityId,
        tokenId: selectedTokenId,
        dry: true,
        refundAddress: isValidEvmAddress(refundAddress) ? refundAddress.trim() : undefined,
      }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, data: d })))
      .then(({ ok, data }) => {
        if (controller.signal.aborted) return;
        if (ok && data.success && data.quote) {
          setLiveQuote(data.quote);
        } else {
          setLiveQuote(null);
          setQuoteError(data.error || "Unable to fetch live cross-chain quote.");
        }
      })
      .catch((err) => {
        if (err?.name !== "AbortError" && !controller.signal.aborted) {
          setLiveQuote(null);
          setQuoteError("Could not reach NEAR Intents quote service.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoadingQuote(false);
      });

    return () => controller.abort();
  }, [entityType, entityId, selectedTokenId, order]); // eslint-disable-line react-hooks/exhaustive-deps

  const startStatusPolling = (orderId: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/intents/status?orderId=${encodeURIComponent(orderId)}`);
        const data = await res.json();
        if (res.ok && data.success && data.order) {
          if (data.order.status === "SETTLED") {
            if (pollRef.current) clearInterval(pollRef.current);
            setStatusStep("SETTLED");
            onSettled(data.order.settlementZecTxid || "");
          } else if (data.order.status === "FAILED" || data.order.status === "REFUNDED") {
            if (pollRef.current) clearInterval(pollRef.current);
            setError("Swap did not complete. Funds will be refunded to your refund address.");
            setStatusStep("READY");
          }
        }
      } catch {
        // silent retry
      }
    }, 4500);
  };

  const handleCreateOrder = async () => {
    setError(null);
    setIsCreatingOrder(true);
    try {
      let refundAddr = isValidEvmAddress(refundAddress) ? refundAddress.trim() : walletAddress;
      if (!refundAddr) {
        if (hasInjectedProvider()) {
          const conn = await connectInjectedWallet();
          refundAddr = conn.address;
          setWalletAddress(conn.address);
          setWalletChainId(conn.chainId);
          setRefundAddress(conn.address);
        } else {
          throw new Error("Enter a valid 0x refund address (or connect an EVM wallet) first.");
        }
      }

      const res = await fetch("/api/intents/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entityType,
          entityId,
          tokenId: selectedTokenId,
          dry: false,
          refundAddress: refundAddr,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.order) {
        throw new Error(data.error || "Failed to create cross-chain payment order.");
      }

      setOrder(data.order);
      setStatusStep("READY");
      startStatusPolling(data.order.orderId);
    } catch (err: any) {
      setError(err?.message || "Failed to initialize cross-chain payment.");
    } finally {
      setIsCreatingOrder(false);
    }
  };

  const handlePayWithWallet = async () => {
    if (!order) return;
    setError(null);
    setIsSendingTx(true);
    try {
      let payer = walletAddress;
      if (!payer) {
        const conn = await connectInjectedWallet();
        payer = conn.address;
        setWalletAddress(conn.address);
        setWalletChainId(conn.chainId);
      }

      const hash = await sendEvmPayment({
        token: order.fromToken,
        depositVaultAddress: order.depositAddress,
        depositAmount: order.depositAmount,
        depositAmountUnits: order.depositAmountUnits,
        fromAddress: payer,
      });

      setTxHash(hash);
      setStatusStep("CONVERTING");
      await fetch("/api/intents/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, depositTxHash: hash }),
      }).catch(() => {});
    } catch (err: any) {
      setError(err?.message || "Wallet transaction was cancelled or failed.");
    } finally {
      setIsSendingTx(false);
    }
  };

  if (order) {
    return (
      <div className="space-y-4 text-left animate-in fade-in">
        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl text-center space-y-1">
          <span className="text-[11px] uppercase font-semibold text-brown-500 tracking-wider">
            Exact Amount to Send
          </span>
          <p className="text-2xl font-mono font-extrabold text-brown-950">
            {order.depositAmount} {order.fromToken.symbol}
          </p>
          <p className="text-xs text-brown-600">
            on <strong>{order.fromToken.networkName}</strong> → delivers <strong>{amountZec} ZEC</strong>
          </p>
        </div>

        {txHash ? (
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-4 h-4 text-emerald-600 animate-spin shrink-0" />
              <div className="min-w-0">
                <p className="font-bold text-emerald-950">Converting privately to ZEC...</p>
                <p className="font-mono text-[11px] text-emerald-700 truncate">
                  {truncateAddress(txHash, 10, 8)}
                </p>
              </div>
            </div>
            <a
              href={getEvmExplorerTxUrl(order.fromToken.chainId, txHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-700 hover:underline flex items-center gap-1 shrink-0 font-semibold"
            >
              <span>View</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        ) : (
          <div className="space-y-2.5">
            <Button
              onClick={handlePayWithWallet}
              disabled={isSendingTx}
              variant="primary"
              className="w-full h-11 text-xs font-semibold gap-2"
            >
              {isSendingTx ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Confirm in Wallet...</span>
                </>
              ) : (
                <>
                  <span>
                    Pay {order.depositAmount} {order.fromToken.symbol} with Wallet
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </Button>

            <button
              type="button"
              onClick={() => setShowQr(!showQr)}
              className="w-full text-center text-xs font-semibold text-brown-600 hover:text-brown-950 py-1 cursor-pointer"
            >
              {showQr ? "Hide Mobile QR" : "Paying from mobile? Show QR Code"}
            </button>

            {showQr && (
              <div className="p-3 bg-butter-50 border border-butter-200 rounded-2xl flex flex-col items-center gap-2">
                <div className="p-2 bg-white rounded-xl border border-butter-200">
                  <QRCodeSVG
                    value={
                      !order.fromToken.contractAddress
                        ? `ethereum:${order.depositAddress}@${order.fromToken.chainId}?value=${order.depositAmountUnits || "0"}`
                        : `ethereum:${order.fromToken.contractAddress}@${order.fromToken.chainId}/transfer?address=${order.depositAddress}&uint256=${order.depositAmountUnits || "0"}`
                    }
                    size={150}
                    bgColor="transparent"
                    fgColor="#1E1315"
                    level="M"
                  />
                </div>
                <p className="text-[11px] font-mono text-brown-600 break-all text-center px-2">
                  {order.depositAddress}
                </p>
              </div>
            )}
          </div>
        )}

        {statusStep === "SETTLED" && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-xs text-emerald-800 font-semibold">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Payment confirmed on Zcash!</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3.5 text-left animate-in fade-in">
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      <EvmWalletCard
        walletAddress={walletAddress}
        chainId={walletChainId}
        selectedToken={selectedToken}
        onConnect={(addr, cId) => {
          setWalletAddress(addr);
          setWalletChainId(cId);
        }}
        onDisconnect={() => {
          setWalletAddress(null);
          setWalletChainId(null);
        }}
        onChainChange={(newCId) => setWalletChainId(newCId)}
      />

      <EvmAssetDropdown
        selectedTokenId={selectedTokenId}
        onSelectToken={(token) => setSelectedTokenId(token.id)}
      />

      {/* Live EXACT_OUTPUT Quote & Fee Breakdown */}
      <div className="p-3.5 bg-white border border-butter-300 rounded-2xl space-y-2 text-xs shadow-subtle">
        <div className="flex items-center justify-between">
          <span className="text-brown-500">Invoice total</span>
          <span className="font-mono font-bold text-brown-950">{amountZec} ZEC</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-brown-500">Exact amount to pay</span>
          <span className="font-mono font-bold text-emerald-700 text-sm">
            {isLoadingQuote
              ? "Fetching live quote..."
              : liveQuote
              ? `${liveQuote.amountInFormatted} ${selectedToken.symbol}`
              : "—"}
          </span>
        </div>
        {liveQuote && !isLoadingQuote && (
          <div className="pt-2 border-t border-butter-200 space-y-1 text-[11px] text-brown-600">
            <div className="flex items-center justify-between">
              <span>
                Est. swap &amp; network fee
                {liveQuote.appFeeBps > 0
                  ? ` (incl. ${(liveQuote.appFeeBps / 100).toFixed(2)}% service fee)`
                  : ""}
              </span>
              <span className="font-mono font-semibold text-brown-900">
                {liveQuote.amountInUsd > liveQuote.amountOutUsd
                  ? `~$${(liveQuote.amountInUsd - liveQuote.amountOutUsd).toFixed(2)}`
                  : "~$0.00"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Estimated arrival</span>
              <span className="font-mono font-semibold text-brown-900">
                ~{Math.max(1, Math.ceil(liveQuote.timeEstimateSeconds / 60))} min
              </span>
            </div>
          </div>
        )}
      </div>

      {quoteError && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-[11px] text-rose-700 font-medium flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
          <span>{quoteError}</span>
        </div>
      )}

      <RefundAddressField
        value={refundAddress}
        onChange={setRefundAddress}
        connectedWalletAddress={walletAddress}
        tokenSymbol={selectedToken.symbol}
        networkName={selectedToken.networkName}
      />

      <div className="flex items-center gap-1.5 text-[11px] font-medium text-brown-700 bg-butter-50 px-3 py-2 rounded-xl border border-butter-200">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span>Private swap via NEAR Confidential Intents · Settles exact ZEC amount</span>
      </div>

      <Button
        onClick={handleCreateOrder}
        disabled={isLoadingQuote || Boolean(quoteError) || !liveQuote || isCreatingOrder}
        variant="primary"
        className="w-full h-11 text-sm font-semibold gap-2"
      >
        {isCreatingOrder ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Creating Payment Quote...</span>
          </>
        ) : (
          <>
            <span>Continue with {selectedToken.symbol}</span>
            <ArrowRight className="w-4 h-4" />
          </>
        )}
      </Button>
    </div>
  );
}
