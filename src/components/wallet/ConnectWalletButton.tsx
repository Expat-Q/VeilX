"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Wallet,
  Copy,
  Check,
  LogOut,
  RefreshCw,
  AlertTriangle,
  ExternalLink,
  Loader2,
  Lock,
  Eye,
} from "lucide-react";
import { useWallet } from "@/components/wallet/WalletProvider";
import { truncateAddress } from "@/lib/utils";

export function ConnectWalletButton({
  compact = false,
  fullWidth = false,
  popoverPlacement = "bottom-right",
}: {
  compact?: boolean;
  fullWidth?: boolean;
  popoverPlacement?: "bottom-right" | "top-left";
}) {
  const {
    connected,
    connecting,
    address,
    walletName,
    totalZec,
    shieldedZec,
    transparentZec,
    isLocked,
    networkMismatch,
    connect,
    disconnect,
    refreshBalance,
    exportViewingKey,
  } = useWallet();

  const [menuOpen, setMenuOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [vkMsg, setVkMsg] = useState<string | null>(null);
  const [syncingVk, setSyncingVk] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const handleConnect = async () => {
    setErrorMsg(null);
    try {
      await connect();
    } catch (err: any) {
      const msg = err?.message || "Could not connect wallet.";
      if (msg === "NO_WALLET_DETECTED") {
        setErrorMsg("No desktop Zcash wallet found. Install Noir Wallet on Chrome/Brave, or use QR / ZIP-321 on mobile.");
        setMenuOpen(true);
      } else {
        setErrorMsg(msg);
        setMenuOpen(true);
      }
    }
  };

  const handleCopy = () => {
    if (!address || address === "shielded_connected") return;
    navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshBalance();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSyncViewingKey = async () => {
    setSyncingVk(true);
    setVkMsg(null);
    setErrorMsg(null);
    try {
      const { viewingKey, walletAddress } = await exportViewingKey();
      const res = await fetch("/api/wallet/viewing-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewingKey,
          ...(walletAddress ? { walletAddress } : {}),
          directPayEnabled: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save viewing key.");
      setVkMsg(`Viewing key synced (${data.fingerprint})`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not export viewing key.");
    } finally {
      setSyncingVk(false);
    }
  };

  const formatBal = (val: number | null) => {
    if (val === null || !Number.isFinite(val)) return "—";
    return `${val.toFixed(4)} ZEC`;
  };

  return (
    <div ref={containerRef} className={`relative ${fullWidth ? "w-full" : "shrink-0"}`}>
      {!connected ? (
        <button
          type="button"
          onClick={handleConnect}
          disabled={connecting}
          className={`inline-flex items-center justify-center gap-2 rounded-xl bg-butter-100 hover:bg-white text-brown-950 border border-butter-300 font-semibold transition-all active:scale-[0.99] shadow-subtle cursor-pointer disabled:opacity-60 whitespace-nowrap ${
            fullWidth
              ? "w-full py-2.5 px-3 text-xs"
              : compact
              ? "px-2.5 py-1.5 text-xs"
              : "px-3 py-1.5 text-xs"
          }`}
          title="Connect Noir / Zcash Browser Wallet"
        >
          {connecting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-brown-700 shrink-0" />
          ) : (
            <Wallet className="w-3.5 h-3.5 text-brown-800 shrink-0" />
          )}
          <span className={compact && !fullWidth ? "hidden sm:inline" : ""}>
            {connecting ? "Connecting..." : "Connect Wallet"}
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border font-semibold text-xs transition-all active:scale-[0.99] shadow-subtle cursor-pointer whitespace-nowrap ${
            fullWidth ? "w-full py-2.5 px-3" : "px-2.5 py-1.5"
          } ${
            networkMismatch
              ? "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
              : "bg-butter-100 text-brown-950 border-butter-300 hover:bg-white"
          }`}
          title={walletName || "Connected Zcash Wallet"}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              networkMismatch ? "bg-amber-500 animate-pulse" : "bg-emerald-500"
            }`}
          />
          {isLocked ? (
            <span className="inline-flex items-center gap-1 text-amber-800 whitespace-nowrap">
              <Lock className="w-3 h-3 shrink-0" />
              <span>Locked</span>
            </span>
          ) : totalZec !== null ? (
            <span className="font-mono font-bold text-brown-950 whitespace-nowrap">
              {totalZec.toFixed(4)} ZEC
            </span>
          ) : null}
          <span className="font-mono text-[11px] text-brown-600 truncate">
            {address && address !== "shielded_connected" ? truncateAddress(address, 4, 4) : "Noir"}
          </span>
        </button>
      )}

      {menuOpen && (
        <div
          className={`absolute w-72 bg-white border border-butter-300 rounded-2xl shadow-2xl p-3.5 z-50 text-brown-900 animate-in fade-in zoom-in-95 duration-150 ${
            popoverPlacement === "top-left" ? "bottom-full left-0 mb-2" : "right-0 top-11"
          }`}
        >
          {!connected ? (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{errorMsg || "No desktop Zcash wallet detected."}</span>
              </div>
              <a
                href="https://zknoir.com"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-brown-900 hover:bg-brown-950 text-butter-100 text-xs font-semibold transition-all"
              >
                <span>Get Noir Wallet</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-butter-200 pb-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      networkMismatch ? "bg-amber-500" : "bg-emerald-500"
                    }`}
                  />
                  <span className="text-xs font-bold text-brown-950">
                    {walletName || "Noir Wallet"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="p-1 rounded-lg hover:bg-butter-100 text-brown-600 transition-colors"
                  title="Refresh balance"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              </div>

              {networkMismatch && (
                <div className="flex items-start gap-2 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Network mismatch: switch Noir Wallet to Zcash{" "}
                    <strong>
                      {process.env.NEXT_PUBLIC_ZCASH_NETWORK === "testnet" ? "Testnet" : "Mainnet"}
                    </strong>{" "}
                    in extension settings.
                  </span>
                </div>
              )}

              {address && address !== "shielded_connected" && (
                <div className="flex items-center justify-between gap-2 bg-butter-50 border border-butter-200 rounded-xl px-2.5 py-2">
                  <span className="font-mono text-[11px] text-brown-800 truncate">
                    {truncateAddress(address, 8, 6)}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="p-1 rounded-md hover:bg-butter-200 text-brown-700 shrink-0"
                    title="Copy address"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="bg-butter-50 border border-butter-200 rounded-xl p-2">
                  <div className="text-[10px] text-brown-500 font-semibold uppercase">Shielded</div>
                  <div className="font-mono font-bold text-brown-950 mt-0.5">
                    {isLocked ? "Locked" : formatBal(shieldedZec)}
                  </div>
                </div>
                <div className="bg-butter-50 border border-butter-200 rounded-xl p-2">
                  <div className="text-[10px] text-brown-500 font-semibold uppercase">Transparent</div>
                  <div className="font-mono font-bold text-brown-950 mt-0.5">
                    {isLocked ? "Locked" : formatBal(transparentZec)}
                  </div>
                </div>
              </div>

              {vkMsg && (
                <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5">
                  {vkMsg}
                </div>
              )}

              {errorMsg && (
                <div className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-2.5 py-1.5">
                  {errorMsg}
                </div>
              )}

              <button
                type="button"
                onClick={handleSyncViewingKey}
                disabled={syncingVk}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-butter-100 hover:bg-butter-200 text-brown-900 border border-butter-300 text-xs font-semibold transition-all cursor-pointer disabled:opacity-60"
              >
                {syncingVk ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{syncingVk ? "Syncing Viewing Key..." : "Sync Viewing Key"}</span>
              </button>

              <button
                type="button"
                onClick={async () => {
                  await disconnect();
                  setMenuOpen(false);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition-all cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Disconnect Wallet</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
