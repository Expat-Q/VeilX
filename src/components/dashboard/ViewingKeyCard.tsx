"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  ShieldCheck,
  KeyRound,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { exportNoirViewingKey } from "@/lib/wallet";

interface ViewingKeyStatus {
  hasViewingKey: boolean;
  keyType: "uivk" | "ufvk" | null;
  fingerprint: string | null;
  walletAddress: string | null;
  network: "mainnet" | "testnet" | null;
  directPayEnabled: boolean;
  addedAt: string | null;
  znsName: string | null;
  znsAddressMismatch: boolean;
}

export function ViewingKeyCard() {
  const [status, setStatus] = useState<ViewingKeyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [manualKey, setManualKey] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/wallet/viewing-key");
      if (res.ok) {
        const data = await res.json();
        setStatus({
          hasViewingKey: Boolean(data.hasViewingKey),
          keyType: data.keyType || null,
          fingerprint: data.fingerprint || null,
          walletAddress: data.walletAddress || null,
          network: data.network || null,
          directPayEnabled: Boolean(data.directPayEnabled),
          addedAt: data.addedAt || null,
          znsName: data.znsName || null,
          znsAddressMismatch: Boolean(data.znsAddressMismatch),
        });
      }
    } catch {
      // Ignore transient load error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const saveViewingKey = async (rawKey: string, walletAddress?: string) => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch("/api/wallet/viewing-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewingKey: rawKey.trim(),
          ...(walletAddress ? { walletAddress } : {}),
          directPayEnabled: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to save viewing key.");
      }
      setManualKey("");
      setShowManual(false);
      setSuccessMsg(
        `Read-only ${(data.keyType || "uivk").toUpperCase()} saved (fingerprint ${data.fingerprint}).`
      );
      await loadStatus();
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not save viewing key.");
    } finally {
      setBusy(false);
    }
  };

  const handleImportFromNoir = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const { viewingKey, walletAddress } = await exportNoirViewingKey();
      await saveViewingKey(viewingKey, walletAddress);
    } catch (err: any) {
      setErrorMsg(
        err?.message ||
          "Could not export viewing key from Noir Wallet. You can paste your uivk1... key manually below."
      );
      setShowManual(true);
      setBusy(false);
    }
  };

  const handleToggleDirectPay = async () => {
    if (!status?.hasViewingKey) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/wallet/viewing-key", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directPayEnabled: !status.directPayEnabled }),
      });
      if (res.ok) {
        await loadStatus();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch("/api/wallet/viewing-key", { method: "DELETE" });
      if (res.ok) {
        setSuccessMsg("Viewing key removed from VeilX.");
        await loadStatus();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;

  return (
    <div className="bg-white border border-butter-300 rounded-2xl p-5 shadow-subtle space-y-3.5">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-brown-900">
            Read-Only Viewing Key
          </h3>
          {status?.hasViewingKey ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 uppercase">
              <ShieldCheck className="w-3 h-3" />
              {status.keyType?.toUpperCase()} Active
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-butter-100 text-brown-600 border border-butter-200">
              Optional
            </span>
          )}
        </div>
        <p className="text-xs text-brown-600 leading-relaxed">
          Import an <strong>Incoming Viewing Key (uivk1...)</strong> for automated shielded payment detection. Read-only keys can never spend funds.
        </p>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {status?.hasViewingKey ? (
        <div className="space-y-2.5 pt-1">
          {status.znsAddressMismatch && (
            <div className="flex items-start justify-between gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-xl p-2.5">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Viewing key mismatch:</strong>{" "}
                  <code className="font-mono">{status.znsName}</code> points to a different wallet than your saved viewing key. Re-import from your{" "}
                  <code className="font-mono">{status.znsName}</code> wallet to stay in sync.
                </span>
              </div>
              <button
                type="button"
                onClick={handleImportFromNoir}
                disabled={busy}
                className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-900 text-white text-[11px] font-semibold hover:bg-amber-950 cursor-pointer"
              >
                Re-sync
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-butter-50 border border-butter-200 rounded-xl px-3 py-2 text-xs">
            <div className="flex items-center gap-2 text-brown-800">
              <KeyRound className="w-3.5 h-3.5 text-brown-600" />
              <span>
                Encrypted key fingerprint:{" "}
                <code className="font-mono font-bold text-brown-950">{status.fingerprint}</code>
              </span>
            </div>
            <button
              type="button"
              onClick={handleRemove}
              disabled={busy}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-[11px] transition-all cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3 h-3" />
              Remove Key
            </button>
          </div>

          <label className="flex items-center justify-between gap-3 bg-white border border-butter-200 rounded-xl px-3 py-2 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-brown-900">
                Direct-to-Wallet PayLinks &amp; Payment Requests (Zero Escrow)
              </div>
              <div className="text-[11px] text-brown-600">
                New PayLinks and Requests route shielded ZEC straight to your wallet address.
              </div>
            </div>
            <input
              type="checkbox"
              checked={status.directPayEnabled}
              onChange={handleToggleDirectPay}
              disabled={busy}
              className="w-4 h-4 accent-brown-900 rounded cursor-pointer"
            />
          </label>
        </div>
      ) : (
        <div className="space-y-2.5 pt-1">
          <div className="text-[11px] text-brown-700 bg-butter-50 border border-butter-200 rounded-xl px-3 py-2.5 leading-relaxed">
            <strong className="text-brown-950">Privacy Tip:</strong> Use a dedicated Noir/Zcash account just for VeilX payments (read-only viewing keys cannot be cryptographically revoked once shared).
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handleImportFromNoir}
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-brown-900 hover:bg-brown-950 text-butter-100 text-xs font-semibold transition-all active:scale-[0.99] cursor-pointer disabled:opacity-60"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{busy ? "Waiting for Noir Wallet..." : "Import from Noir Wallet"}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowManual((prev) => !prev)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-butter-50 hover:bg-butter-100 text-brown-800 border border-butter-200 text-xs font-semibold transition-all cursor-pointer"
            >
              <span>Paste uivk1... Manually</span>
              {showManual ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {showManual && (
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <input
                type="password"
                value={manualKey}
                onChange={(e) => setManualKey(e.target.value)}
                placeholder="Paste your read-only uivk1... (preferred) or uview1..."
                className="flex-1 px-3 py-2 rounded-xl bg-butter-50 border border-butter-300 text-xs font-mono text-brown-950 focus:outline-none focus:ring-2 focus:ring-brown-900/20"
              />
              <button
                type="button"
                onClick={() => saveViewingKey(manualKey)}
                disabled={busy || !manualKey.trim()}
                className="px-4 py-2 rounded-xl bg-brown-900 hover:bg-brown-950 text-butter-100 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
              >
                Save Encrypted
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
