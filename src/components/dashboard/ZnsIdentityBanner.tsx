"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Wallet,
  ExternalLink,
  Copy,
  Check,
  X,
  Smartphone,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  connectBrowserWallet,
  sendBrowserTransaction,
  isMobileDevice,
} from "@/lib/wallet";
import { truncateAddress } from "@/lib/utils";
import { QRCodeSVG } from "qrcode.react";

interface ZnsIdentityBannerProps {
  username?: string;
}

export function ZnsIdentityBanner({ username }: ZnsIdentityBannerProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [boundZns, setBoundZns] = useState<{
    znsName: string;
    znsBoundAddress?: string | null;
  } | null>(null);
  const [checkResult, setCheckResult] = useState<{
    found: boolean;
    available: boolean;
    displayName: string;
    feeZec: number;
    suggestions?: string[];
  } | null>(null);

  const [selectedName, setSelectedName] = useState("");
  const [showNamePicker, setShowNamePicker] = useState(false);
  const [customNameInput, setCustomNameInput] = useState("");
  const [isCheckingName, setIsCheckingName] = useState(false);
  const [connectedAddress, setConnectedAddress] = useState("");
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [showMobileQr, setShowMobileQr] = useState(false);
  const [claimData, setClaimData] = useState<{
    uri: string;
    treasuryAddress: string;
    feeZec: number;
    memo: string;
    displayName: string;
    txid?: string;
  } | null>(null);
  const [showClaimDrawer, setShowClaimDrawer] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  useEffect(() => {
    setIsMobile(isMobileDevice());
  }, []);

  const loadZnsState = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const meRes = await fetch("/api/auth/me");
      const meData = await meRes.json().catch(() => ({}));
      if (meData?.user?.znsName) {
        setBoundZns({
          znsName: meData.user.znsName,
          znsBoundAddress: meData.user.znsBoundAddress,
        });
        setIsLoading(false);
        return;
      }
      setBoundZns(null);

      if (username) {
        const chkRes = await fetch("/api/zns/check");
        const chkData = await chkRes.json().catch(() => ({}));
        if (chkRes.ok && chkData.success) {
          setCheckResult(chkData);
          setSelectedName(chkData.displayName);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setIsLoading(false);
    }
  }, [username]);

  useEffect(() => {
    loadZnsState();
  }, [loadZnsState]);

  const handleCheckCustomName = async (nameOverride?: string) => {
    const raw = (nameOverride ?? customNameInput)
      .trim()
      .toLowerCase()
      .replace(/^@/, "")
      .replace(/\.(zcash|zec)$/i, "");

    if (!raw) {
      setErrorMsg("Enter a custom Zcash name to check availability.");
      return;
    }

    setIsCheckingName(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/zns/check?name=${encodeURIComponent(raw)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not check that Zcash Name.");
      }
      setCheckResult(data);
      setSelectedName(data.displayName);
      setClaimData(null);
      setShowMobileQr(false);
      setShowNamePicker(false);
      setCustomNameInput("");
    } catch (e: any) {
      setErrorMsg(e.message || "Failed to check Zcash Name availability.");
    } finally {
      setIsCheckingName(false);
    }
  };

  const handleVerifyWithWallet = async (nameToBind: string) => {
    setIsBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const wallet = await connectBrowserWallet();
      if (!wallet?.address || wallet.address === "shielded_connected") {
        throw new Error(
          "Could not read a Unified Address from your browser wallet. Unlock Noir Wallet and try again."
        );
      }
      const res = await fetch("/api/zns/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameToBind,
          walletAddress: wallet.address,
          method: "wallet_match",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Ownership verification failed.");
      }
      setStatusMsg(data.message || `${nameToBind} bound!`);
      await loadZnsState();
    } catch (e: any) {
      setErrorMsg(e.message || "Failed to verify Zcash Name ownership.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleConnectWalletForClaim = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const wallet = await connectBrowserWallet();
      if (wallet?.address && wallet.address !== "shielded_connected") {
        setConnectedAddress(wallet.address);
        setShowManualPaste(false);
      } else {
        setShowManualPaste(true);
        setErrorMsg("Unlock your Zcash browser wallet, or paste your u1... address below.");
      }
    } catch (e: any) {
      setShowManualPaste(true);
      setErrorMsg(
        e.message || "No desktop Zcash wallet detected. Paste your mobile wallet u1... address."
      );
    } finally {
      setIsBusy(false);
    }
  };

  const fetchClaimPayload = async () => {
    const res = await fetch("/api/zns/claim-uri", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: selectedName.trim(),
        recipientUa: connectedAddress.trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Failed to prepare ZNS registration.");
    }
    return {
      uri: data.uri as string,
      treasuryAddress: data.treasuryAddress as string,
      feeZec: data.feeZec as number,
      memo: data.memo as string,
      displayName: data.displayName as string,
    };
  };

  const handlePayWithDesktopWallet = async () => {
    if (!selectedName.trim() || !connectedAddress.trim()) return;
    setIsBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload = claimData || (await fetchClaimPayload());
      setClaimData(payload);

      const { txid } = await sendBrowserTransaction({
        to: payload.treasuryAddress,
        amountZec: payload.feeZec,
        memo: payload.memo,
      });

      setClaimData({ ...payload, txid });
      setStatusMsg(
        `Registration transaction broadcasted (${txid.slice(0, 12)}...). Wait ~75s for 1 confirmation, then click Verify & Bind.`
      );
    } catch (e: any) {
      setErrorMsg(e.message || "Desktop wallet payment was cancelled or failed.");
    } finally {
      setIsBusy(false);
    }
  };

  const handlePrepareMobileZip321 = async () => {
    if (!selectedName.trim() || !connectedAddress.trim()) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const payload = claimData || (await fetchClaimPayload());
      setClaimData(payload);
      setShowMobileQr(true);
    } catch (e: any) {
      setErrorMsg(e.message || "Failed to generate ZIP-321 payment request.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmClaimBind = async () => {
    const targetName = claimData?.displayName || selectedName;
    if (!targetName) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/zns/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: targetName,
          method: "zip321_claim",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Claim not confirmed on-chain yet.");
      }
      setShowClaimDrawer(false);
      setClaimData(null);
      await loadZnsState();
    } catch (e: any) {
      setErrorMsg(e.message || "Could not confirm registration yet.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleUnbind = async () => {
    setIsBusy(true);
    try {
      await fetch("/api/zns/bind", { method: "DELETE" });
      await loadZnsState();
    } finally {
      setIsBusy(false);
    }
  };

  if (isLoading) return null;

  if (boundZns) {
    return (
      <div className="p-3.5 bg-emerald-50/80 border border-emerald-200 rounded-2xl flex items-center justify-between gap-3 text-left shadow-subtle">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-100 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-extrabold text-emerald-950 font-mono">
                {boundZns.znsName}
              </span>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-200/70 text-emerald-900">
                1-Click Payouts Active
              </span>
            </div>
            {boundZns.znsBoundAddress && (
              <p className="text-xs font-mono text-emerald-800 truncate">
                Resolves to {truncateAddress(boundZns.znsBoundAddress, 10, 8)}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={handleUnbind}
          disabled={isBusy}
          className="text-xs font-semibold text-emerald-800 hover:text-rose-700 px-2.5 py-1 rounded-lg hover:bg-white/70 transition-colors shrink-0 cursor-pointer"
        >
          Unbind
        </button>
      </div>
    );
  }

  if (!checkResult) return null;

  return (
    <div className="p-4 bg-butter-50 border border-butter-200 rounded-xl space-y-3 text-left">
      {!showClaimDrawer ? (
        <div className="space-y-3">
          {showNamePicker ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCheckCustomName();
              }}
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-brown-800">
                  Choose a custom <span className="font-mono">.zcash</span> name
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowNamePicker(false);
                    setErrorMsg(null);
                  }}
                  className="text-xs font-medium text-brown-500 hover:text-brown-900 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type="text"
                    value={customNameInput}
                    onChange={(e) => {
                      setCustomNameInput(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder="e.g. satoshi"
                    autoFocus
                    className="w-full h-9 pl-3 pr-16 bg-white border border-butter-300 rounded-lg font-mono text-xs text-brown-950 focus:outline-none focus:border-brown-700"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono text-brown-400 pointer-events-none">
                    .zcash
                  </span>
                </div>
                <Button
                  type="submit"
                  isLoading={isCheckingName}
                  variant="primary"
                  className="h-9 px-3.5 text-xs font-semibold cursor-pointer shrink-0"
                >
                  Check
                </Button>
              </div>
              <p className="text-[11px] text-brown-500">
                Fee varies by length (7+ chars: 0.0025 ZEC, shorter names cost more).
              </p>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0 space-y-0.5">
                {checkResult.found ? (
                  <>
                    <p className="text-sm font-semibold text-brown-950">
                      <span className="font-mono">{checkResult.displayName}</span> is already registered
                    </p>
                    <p className="text-xs text-brown-600">
                      Own it? Connect your wallet to bind it, or choose another name.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-brown-950">
                      <span className="font-mono">{checkResult.displayName}</span> is available ({checkResult.feeZec} ZEC)
                    </p>
                    <p className="text-xs text-brown-600">
                      Bind a Zcash Name for 1-click shielded payouts.
                    </p>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {checkResult.found && (
                  <Button
                    onClick={() => handleVerifyWithWallet(checkResult.displayName)}
                    isLoading={isBusy}
                    variant="primary"
                    className="h-9 px-3.5 text-xs font-semibold cursor-pointer focus-visible:ring-1"
                  >
                    <Wallet className="w-3.5 h-3.5 mr-1.5" />
                    <span>Verify &amp; Bind</span>
                  </Button>
                )}

                {checkResult.available && (
                  <Button
                    onClick={() => setShowClaimDrawer(true)}
                    variant="primary"
                    className="h-9 px-3.5 text-xs font-semibold cursor-pointer focus-visible:ring-1"
                  >
                    <span>Claim {checkResult.displayName}</span>
                  </Button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setCustomNameInput(selectedName.replace(/\.(zcash|zec)$/i, ""));
                    setShowNamePicker(true);
                    setErrorMsg(null);
                  }}
                  className="h-9 px-3 rounded-lg border border-butter-300 bg-white hover:bg-butter-100 text-xs font-medium text-brown-700 hover:text-brown-950 transition-colors cursor-pointer"
                >
                  Change name
                </button>
              </div>
            </div>
          )}

          {!showNamePicker && checkResult.found && checkResult.suggestions && checkResult.suggestions.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
              <span className="text-[11px] text-brown-500">Available alternatives:</span>
              {checkResult.suggestions.map((sug) => (
                <button
                  key={sug}
                  type="button"
                  onClick={() => handleCheckCustomName(sug)}
                  className="px-2 py-0.5 rounded-md bg-white border border-butter-300 hover:border-brown-700 text-[11px] font-mono text-brown-800 cursor-pointer transition-colors"
                >
                  {sug}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-brown-950 truncate">
                Bind <span className="font-mono">{selectedName}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowClaimDrawer(false);
                  setCustomNameInput(selectedName.replace(/\.(zcash|zec)$/i, ""));
                  setShowNamePicker(true);
                  setClaimData(null);
                  setShowMobileQr(false);
                  setErrorMsg(null);
                }}
                className="text-xs font-medium text-brown-500 hover:text-brown-900 underline cursor-pointer shrink-0"
              >
                Change
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowClaimDrawer(false);
                setShowManualPaste(false);
                setErrorMsg(null);
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-brown-500 hover:text-brown-900 cursor-pointer shrink-0"
            >
              <span>Cancel</span>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <p className="text-xs text-brown-600 leading-relaxed">
            ZNS bindings are public on-chain. Connect your Zcash wallet to bind a Unified Address (<code className="font-mono">u1...</code>) to <strong className="font-mono">{selectedName}</strong>.
          </p>

          {/* Step 1: Connect Wallet (auto-fills Unified Address) */}
          {!connectedAddress ? (
            <div className="space-y-2.5">
              {!isMobile && (
                <Button
                  type="button"
                  onClick={handleConnectWalletForClaim}
                  isLoading={isBusy}
                  variant="primary"
                  className="w-full h-10 text-sm font-semibold cursor-pointer focus-visible:ring-1"
                >
                  <Wallet className="w-4 h-4 mr-2" />
                  <span>Connect Wallet</span>
                </Button>
              )}

              {(isMobile || showManualPaste) && (
                <input
                  type="text"
                  value={connectedAddress}
                  onChange={(e) => setConnectedAddress(e.target.value)}
                  placeholder="Paste Unified Address from ZODL / Edge / Zingo! (u1...)"
                  className="w-full h-10 px-3 bg-white border border-butter-300 rounded-xl font-mono text-xs text-brown-950"
                />
              )}

              {!isMobile && !showManualPaste && (
                <button
                  type="button"
                  onClick={() => setShowManualPaste(true)}
                  className="w-full text-center text-xs text-brown-500 hover:text-brown-900 cursor-pointer"
                >
                  Or paste mobile wallet address (<span className="font-mono">u1...</span>)
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Connected Wallet Summary */}
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-emerald-900 block">
                    Wallet Address Ready
                  </span>
                  <span className="text-xs font-mono text-emerald-800 truncate block">
                    {truncateAddress(connectedAddress, 12, 10)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setConnectedAddress("");
                    setClaimData(null);
                    setShowMobileQr(false);
                  }}
                  className="text-xs font-semibold text-emerald-800 hover:text-rose-700 cursor-pointer shrink-0"
                >
                  Change
                </button>
              </div>

              {/* Step 2: Pay & Register */}
              {!isMobile && !showMobileQr ? (
                <div className="space-y-2">
                  <Button
                    type="button"
                    onClick={handlePayWithDesktopWallet}
                    isLoading={isBusy}
                    variant="primary"
                    className="w-full h-10 text-sm font-bold cursor-pointer"
                  >
                    <Wallet className="w-4 h-4 mr-2" />
                    <span>
                      Pay {checkResult.feeZec} ZEC & Register with Noir Wallet
                    </span>
                  </Button>
                  <button
                    type="button"
                    onClick={handlePrepareMobileZip321}
                    className="w-full flex items-center justify-center gap-1.5 text-xs text-brown-600 hover:text-brown-900 underline cursor-pointer pt-1"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Pay with mobile wallet instead (ZIP-321 QR)</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3 text-center">
                  {!claimData ? (
                    <Button
                      type="button"
                      onClick={handlePrepareMobileZip321}
                      isLoading={isBusy}
                      variant="primary"
                      className="w-full h-10 text-sm font-bold cursor-pointer"
                    >
                      Continue to Mobile Wallet Payment
                    </Button>
                  ) : (
                    <>
                      {!isMobile && (
                        <div className="inline-block p-3 bg-white rounded-xl border border-butter-200">
                          <QRCodeSVG value={claimData.uri} size={156} />
                        </div>
                      )}
                      <p className="text-xs text-brown-700">
                        Send <strong>{claimData.feeZec} ZEC</strong> with the pre-filled registration memo using ZODL, Edge, or Zingo!.
                      </p>
                      <div className="flex gap-2">
                        <a
                          href={claimData.uri}
                          className="flex-1 inline-flex items-center justify-center h-10 px-4 rounded-full bg-brown-900 text-white text-xs font-bold hover:bg-brown-950"
                        >
                          <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
                          Open in Zcash Wallet
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(claimData.uri);
                            setCopiedUri(true);
                            setTimeout(() => setCopiedUri(false), 2000);
                          }}
                          className="inline-flex items-center justify-center h-10 px-3.5 rounded-full border border-butter-300 bg-white text-xs font-bold text-brown-900 cursor-pointer"
                          title="Copy ZIP-321 URI"
                        >
                          {copiedUri ? (
                            <Check className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {claimData && (
                <Button
                  type="button"
                  onClick={handleConfirmClaimBind}
                  isLoading={isBusy}
                  variant="outline"
                  className="w-full h-10 text-xs font-bold cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5 text-emerald-600" />
                  <span>I&apos;ve Paid — Verify & Bind {claimData.displayName}</span>
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {statusMsg && (
        <p className="text-xs text-emerald-700 font-semibold flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </p>
      )}
      {errorMsg && (
        <p className="text-xs text-rose-600 font-medium flex items-center gap-1.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </p>
      )}
    </div>
  );
}
