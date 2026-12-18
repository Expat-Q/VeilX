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
  Smartphone,
  QrCode,
  ArrowLeft,
  ArrowRight,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ManualZcashPaymentCard } from "@/components/ui/ManualZcashPaymentCard";
import {
  connectBrowserWallet,
  sendBrowserTransaction,
  signMessageWithNoir,
  exportNoirViewingKey,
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
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [claimStep, setClaimStep] = useState<1 | 2 | 3>(1);
  const [payTab, setPayTab] = useState<"wallet" | "qr">("wallet");

  const [boundZns, setBoundZns] = useState<{
    znsName: string;
    znsBoundAddress?: string | null;
  } | null>(null);
  const [checkResult, setCheckResult] = useState<{
    found: boolean;
    available: boolean;
    displayName: string;
    feeZec: number;
    usdPrice?: number;
    quotes?: Array<{
      term: "1y" | "2y" | "3y" | "forever";
      label: string;
      usdPrice: number;
      feeZec: number;
      bestValue?: boolean;
    }>;
    suggestions?: string[];
  } | null>(null);

  const [selectedName, setSelectedName] = useState("");
  const [selectedTerm, setSelectedTerm] = useState<"1y" | "2y" | "3y" | "forever">("1y");
  const [vkSyncMsg, setVkSyncMsg] = useState<string | null>(null);
  const [showNamePicker, setShowNamePicker] = useState(false);
  const [customNameInput, setCustomNameInput] = useState("");
  const [isCheckingName, setIsCheckingName] = useState(false);
  const [connectedAddress, setConnectedAddress] = useState("");
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [claimData, setClaimData] = useState<{
    uri: string;
    treasuryAddress: string;
    feeZec: number;
    memo: string;
    displayName: string;
    txid?: string;
  } | null>(null);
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
      setErrorMsg("Enter a Zcash name to check availability.");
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
          "Could not read a Zcash address from your browser wallet. Unlock Noir Wallet and try again."
        );
      }

      const challengeRes = await fetch("/api/zns/claim-uri", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameToBind,
          recipientUa: wallet.address,
          mode: "verify_existing",
        }),
      });
      const challengeData = await challengeRes.json().catch(() => ({}));
      if (!challengeRes.ok || !challengeData?.challengeMessage) {
        throw new Error(challengeData.error || "Could not initialize ownership challenge.");
      }

      const signed = await signMessageWithNoir(challengeData.challengeMessage);

      const res = await fetch("/api/zns/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameToBind,
          signatureHex: signed.signature,
          publicKeyHex: signed.pubkey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Ownership verification failed.");
      }
      setStatusMsg(data.message || `${nameToBind} bound!`);
      setIsModalOpen(false);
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
        setErrorMsg("Unlock your browser wallet, or paste your u1... address below.");
      }
    } catch (e: any) {
      setShowManualPaste(true);
      setErrorMsg(
        e.message || "No desktop Zcash wallet detected. Paste your u1... address below."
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
        term: selectedTerm,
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

  const handleProceedToPaymentStep = async () => {
    const trimmed = connectedAddress.trim();
    if (!trimmed.startsWith("u1") && !trimmed.startsWith("zu1") && !trimmed.startsWith("utest1")) {
      setErrorMsg("Please enter a valid shielded Unified Address starting with u1...");
      return;
    }

    setIsBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload =
        claimData && claimData.displayName === selectedName.trim()
          ? claimData
          : await fetchClaimPayload();
      setClaimData(payload);
      setPayTab("wallet");
      setClaimStep(3);
    } catch (e: any) {
      setErrorMsg(e.message || "Could not prepare payment details.");
    } finally {
      setIsBusy(false);
    }
  };

  const handlePayWithDesktopWallet = async () => {
    if (!claimData) return;
    setIsBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { txid } = await sendBrowserTransaction({
        to: claimData.treasuryAddress,
        amountZec: claimData.feeZec,
        memo: claimData.memo,
      });

      setClaimData({ ...claimData, txid });
      setStatusMsg(
        `Transaction sent (${txid.slice(0, 12)}...). Wait ~75s for 1 confirmation, then confirm below.`
      );
    } catch (e: any) {
      setErrorMsg(e.message || "Desktop wallet payment was cancelled or failed.");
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
          ...(claimData?.txid ? { registrationTxid: claimData.txid } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Claim not confirmed on-chain yet.");
      }
      setClaimData(null);
      setClaimStep(1);
      setIsModalOpen(false);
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
      setIsModalOpen(false);
      await loadZnsState();
    } finally {
      setIsBusy(false);
    }
  };

  const openClaimModal = () => {
    setClaimStep(1);
    setErrorMsg(null);
    setStatusMsg(null);
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  if (isLoading) return null;
  if (!boundZns && !checkResult) return null;

  const activeQuote = checkResult?.quotes?.find((x) => x.term === selectedTerm);

  return (
    <>
      {/* Sleek Single-Row Home Bar */}
      {boundZns ? (
        <div className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl flex items-center justify-between gap-3 text-left">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-white border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-xs font-bold text-emerald-950 font-mono truncate">
                  {boundZns.znsName}
                </p>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-200/70 text-emerald-900 shrink-0">
                  Active
                </span>
              </div>
              <p className="text-[11px] text-emerald-800 truncate font-mono">
                {boundZns.znsBoundAddress
                  ? truncateAddress(boundZns.znsBoundAddress, 10, 8)
                  : "1-click shielded payouts"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="px-3 py-1.5 bg-white hover:bg-emerald-100/70 border border-emerald-300 text-emerald-950 font-semibold text-xs rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            Manage
          </button>
        </div>
      ) : checkResult ? (
        <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-xl flex items-center justify-between gap-3 text-left">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-white border border-butter-300 text-brown-900 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-brown-950 font-mono truncate">
                {checkResult.displayName}
              </p>
              <p className="text-[11px] text-brown-600 truncate">
                {checkResult.available
                  ? `Available · from ${checkResult.feeZec} ZEC`
                  : "Registered — verify or pick another"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openClaimModal}
            className="px-3 py-1.5 bg-brown-900 hover:bg-brown-950 text-white font-semibold text-xs rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            {checkResult.available ? "Claim .zec" : "Bind .zec"}
          </button>
        </div>
      ) : null}

      {/* Clean Focused 3-Step Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={closeModal}
        title={boundZns ? boundZns.znsName : "Zcash Name (.zec)"}
        subtitle={
          boundZns
            ? "Bound shielded identity for 1-click payouts"
            : "Step-by-step on-chain registration & payout binding"
        }
        maxWidth="md"
        centerOnMobile
      >
        {boundZns ? (
          <div className="space-y-4 pt-1">
            <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-2xl space-y-2 text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-extrabold text-emerald-950 font-mono">
                  {boundZns.znsName}
                </span>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-200/70 text-emerald-900">
                  1-Click Payouts Active
                </span>
              </div>
              {boundZns.znsBoundAddress && (
                <p className="text-xs font-mono text-emerald-800 break-all">
                  Resolves to {boundZns.znsBoundAddress}
                </p>
              )}
              {vkSyncMsg && (
                <p className="text-xs font-medium text-emerald-900 pt-1">{vkSyncMsg}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Button
                type="button"
                variant="outline"
                isLoading={isBusy}
                onClick={async () => {
                  setIsBusy(true);
                  setVkSyncMsg(null);
                  try {
                    const { viewingKey, walletAddress } = await exportNoirViewingKey();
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
                    setVkSyncMsg(`Viewing key synced (${data.fingerprint})`);
                  } catch (e: any) {
                    setVkSyncMsg(e?.message || "Could not sync viewing key.");
                  } finally {
                    setIsBusy(false);
                  }
                }}
                className="w-full h-10 text-xs font-semibold cursor-pointer"
              >
                Sync Viewing Key
              </Button>
              <Button
                type="button"
                variant="outline"
                isLoading={isBusy}
                onClick={handleUnbind}
                className="w-full h-10 text-xs font-semibold text-rose-700 border-rose-200 hover:bg-rose-50 cursor-pointer"
              >
                Unbind .zec Name
              </Button>
            </div>
          </div>
        ) : checkResult ? (
          <div className="space-y-5 pt-1">
            {/* Step Progress Pill Bar */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-butter-50 border border-butter-200 rounded-xl text-[11px] font-semibold">
              {[
                { num: 1, label: "1. Name" },
                { num: 2, label: "2. Address" },
                { num: 3, label: "3. Pay & Bind" },
              ].map((s) => (
                <div
                  key={s.num}
                  className={`py-1.5 px-2 rounded-lg text-center transition-all ${
                    claimStep === s.num
                      ? "bg-white text-brown-950 font-bold shadow-subtle border border-butter-200"
                      : claimStep > s.num
                      ? "text-emerald-700"
                      : "text-brown-400"
                  }`}
                >
                  {s.label}
                </div>
              ))}
            </div>

            {/* STEP 1: Name & Term */}
            {claimStep === 1 && (
              <div className="space-y-4">
                {showNamePicker ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCheckCustomName();
                    }}
                    className="space-y-3 p-4 bg-butter-50/70 border border-butter-200 rounded-2xl"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-brown-900">
                        Search any <span className="font-mono">.zec</span> name
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowNamePicker(false);
                          setErrorMsg(null);
                        }}
                        className="text-xs font-semibold text-brown-500 hover:text-brown-900 cursor-pointer"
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
                          className="w-full h-10 pl-3 pr-14 bg-white border border-butter-300 rounded-xl font-mono text-xs text-brown-950 focus:outline-none focus:border-brown-700"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono text-brown-400 pointer-events-none">
                          .zec
                        </span>
                      </div>
                      <Button
                        type="submit"
                        isLoading={isCheckingName}
                        variant="primary"
                        className="h-10 px-4 text-xs font-semibold cursor-pointer shrink-0"
                      >
                        Check
                      </Button>
                    </div>
                    <p className="text-[11px] text-brown-500">
                      Official Zcash Names pricing by length (10+ chars: $18/yr · Forever = 4x yearly).
                    </p>
                  </form>
                ) : (
                  <div className="p-4 bg-butter-50/70 border border-butter-200 rounded-2xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-base font-extrabold font-mono text-brown-950 truncate">
                          {checkResult.displayName}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                            checkResult.available
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {checkResult.available ? "Available" : "Registered"}
                        </span>
                      </div>
                      <p className="text-xs text-brown-600 mt-0.5">
                        {checkResult.available
                          ? activeQuote
                            ? `${activeQuote.feeZec} ZEC (≈ $${activeQuote.usdPrice}) · ${activeQuote.label}`
                            : `From ${checkResult.feeZec} ZEC`
                          : "Own this name? Verify with Noir or search another."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomNameInput("");
                        setShowNamePicker(true);
                        setErrorMsg(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-butter-100 border border-butter-300 text-xs font-semibold text-brown-800 shrink-0 cursor-pointer transition-colors"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Change</span>
                    </button>
                  </div>
                )}

                {/* Registration Term Selector */}
                {!showNamePicker && checkResult.available && checkResult.quotes && checkResult.quotes.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-brown-500">
                      Choose Registration Term
                    </p>
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      {checkResult.quotes.map((q) => {
                        const active = selectedTerm === q.term;
                        return (
                          <button
                            key={q.term}
                            type="button"
                            onClick={() => {
                              setSelectedTerm(q.term);
                              setClaimData(null);
                            }}
                            className={`relative p-3 rounded-2xl border text-center transition-all cursor-pointer ${
                              active
                                ? "bg-butter-50 border-brown-900 ring-1 ring-brown-900 shadow-subtle"
                                : "bg-white border-butter-300 hover:bg-butter-50/50"
                            }`}
                          >
                            {q.bestValue && (
                              <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[9px] font-bold uppercase whitespace-nowrap shadow-sm">
                                Best value
                              </span>
                            )}
                            <div className="text-xs font-bold text-brown-950">{q.label}</div>
                            <div className="text-sm font-mono font-extrabold text-brown-900 mt-0.5">
                              {q.feeZec} ZEC
                            </div>
                            <div className="text-[11px] text-brown-500">≈ ${q.usdPrice}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Taken Name Alternatives */}
                {!showNamePicker && checkResult.found && checkResult.suggestions && checkResult.suggestions.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-brown-500">
                      Available alternatives:
                    </p>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {checkResult.suggestions.map((sug) => (
                        <button
                          key={sug}
                          type="button"
                          onClick={() => handleCheckCustomName(sug)}
                          className="px-2.5 py-1 rounded-lg bg-butter-50 border border-butter-300 hover:border-brown-700 text-xs font-mono text-brown-800 cursor-pointer transition-colors"
                        >
                          {sug}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Step 1 Primary CTA */}
                {!showNamePicker && (
                  <div className="pt-1">
                    {checkResult.available ? (
                      <Button
                        type="button"
                        onClick={() => {
                          setErrorMsg(null);
                          setClaimStep(2);
                        }}
                        variant="primary"
                        className="w-full h-11 text-sm font-bold cursor-pointer"
                      >
                        <span>Continue</span>
                        <ArrowRight className="w-4 h-4 ml-2" />
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => handleVerifyWithWallet(checkResult.displayName)}
                        isLoading={isBusy}
                        variant="primary"
                        className="w-full h-11 text-sm font-bold cursor-pointer"
                      >
                        <Wallet className="w-4 h-4 mr-2" />
                        <span>Verify Ownership with Wallet</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* STEP 2: Destination Unified Address */}
            {claimStep === 2 && (
              <div className="space-y-4">
                <div className="px-3.5 py-2.5 bg-butter-50 border border-butter-200 rounded-xl flex items-center justify-between text-xs">
                  <span className="font-mono font-bold text-brown-950">{selectedName}</span>
                  <span className="font-mono font-semibold text-brown-700">
                    {activeQuote?.feeZec ?? checkResult.feeZec} ZEC · {activeQuote?.label || selectedTerm}
                  </span>
                </div>

                <div className="space-y-2.5">
                  <label className="text-xs font-bold text-brown-900 block">
                    Your Shielded Unified Address (<span className="font-mono">u1...</span>)
                  </label>
                  <p className="text-xs text-brown-600 leading-relaxed">
                    Tips, requests, and invoices sent to <span className="font-mono font-semibold">{selectedName}</span> will settle here.
                  </p>

                  {!isMobile && !showManualPaste ? (
                    <div className="space-y-2.5 pt-1">
                      {connectedAddress ? (
                        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[11px] font-bold text-emerald-900 block">
                              Wallet Connected
                            </span>
                            <span className="text-xs font-mono text-emerald-800 truncate block">
                              {truncateAddress(connectedAddress, 14, 10)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setConnectedAddress("");
                              setClaimData(null);
                            }}
                            className="text-xs font-semibold text-emerald-800 hover:text-rose-700 cursor-pointer shrink-0"
                          >
                            Change
                          </button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          onClick={handleConnectWalletForClaim}
                          isLoading={isBusy}
                          variant="outline"
                          className="w-full h-11 text-xs font-bold cursor-pointer"
                        >
                          <Wallet className="w-4 h-4 mr-2" />
                          <span>Connect Noir / Browser Wallet</span>
                        </Button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowManualPaste(true)}
                        className="w-full text-center text-xs text-brown-500 hover:text-brown-900 underline cursor-pointer"
                      >
                        Or paste a mobile wallet address (u1...)
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <input
                        type="text"
                        value={connectedAddress}
                        onChange={(e) => {
                          setConnectedAddress(e.target.value);
                          setClaimData(null);
                          setErrorMsg(null);
                        }}
                        placeholder="u1..."
                        className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl font-mono text-xs text-brown-950 focus:outline-none focus:border-brown-700"
                      />
                      <p className="text-[11px] text-brown-500">
                        Open ZODL, Zingo!, or Edge → Receive → Copy Unified Address.
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2.5 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setErrorMsg(null);
                      setClaimStep(1);
                    }}
                    className="h-11 px-4 text-xs font-bold cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                    <span>Back</span>
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    isLoading={isBusy}
                    disabled={!connectedAddress.trim()}
                    onClick={handleProceedToPaymentStep}
                    className="flex-1 h-11 text-sm font-bold cursor-pointer"
                  >
                    <span>Continue to Pay</span>
                    <ArrowRight className="w-4 h-4 ml-2" />
                  </Button>
                </div>
              </div>
            )}

            {/* STEP 3: Pay & Verify On-Chain */}
            {claimStep === 3 && claimData && (
              <div className="space-y-4">
                {/* Payment Summary Header */}
                <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-brown-500">
                      Amount Due
                    </p>
                    <p className="text-lg font-mono font-extrabold text-brown-950">
                      {claimData.feeZec} ZEC
                    </p>
                  </div>
                  <div className="text-right min-w-0">
                    <p className="text-xs font-mono font-bold text-brown-900 truncate">
                      {claimData.displayName}
                    </p>
                    <p className="text-[11px] font-mono text-brown-500 truncate">
                      → {truncateAddress(connectedAddress, 8, 6)}
                    </p>
                  </div>
                </div>

                {/* Method Switcher (Wallet / QR) */}
                <div className="grid grid-cols-2 gap-1 p-1 bg-butter-50 border border-butter-200 rounded-xl text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setPayTab("wallet")}
                    className={`py-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      payTab === "wallet"
                        ? "bg-brown-900 text-white shadow-sm"
                        : "text-brown-600 hover:text-brown-950"
                    }`}
                  >
                    {isMobile ? <Smartphone className="w-3.5 h-3.5" /> : <Wallet className="w-3.5 h-3.5" />}
                    <span>{isMobile ? "Wallet App" : "Browser Wallet"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayTab("qr")}
                    className={`py-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      payTab === "qr"
                        ? "bg-brown-900 text-white shadow-sm"
                        : "text-brown-600 hover:text-brown-950"
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>Scan QR</span>
                  </button>
                </div>

                {payTab === "wallet" ? (
                  <div className="space-y-3">
                    {!isMobile ? (
                      <Button
                        type="button"
                        onClick={handlePayWithDesktopWallet}
                        isLoading={isBusy}
                        variant="primary"
                        className="w-full h-11 text-sm font-bold cursor-pointer"
                      >
                        <Wallet className="w-4 h-4 mr-2" />
                        <span>Pay {claimData.feeZec} ZEC with Noir Wallet</span>
                      </Button>
                    ) : (
                      <>
                        <div className="flex gap-2">
                          <a
                            href={claimData.uri}
                            className="flex-1 inline-flex items-center justify-center h-11 px-4 rounded-xl bg-brown-900 text-white text-xs font-bold hover:bg-brown-950"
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
                            className="inline-flex items-center justify-center h-11 px-3.5 rounded-xl border border-butter-300 bg-white text-xs font-bold text-brown-900 cursor-pointer shrink-0"
                            title="Copy ZIP-321 URI"
                          >
                            {copiedUri ? (
                              <Check className="w-4 h-4 text-emerald-600" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>
                        </div>

                        <ManualZcashPaymentCard
                          address={claimData.treasuryAddress}
                          amountZec={claimData.feeZec}
                          memo={claimData.memo}
                          addressLabel="ZNS Treasury Address"
                        />
                      </>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3 text-center">
                    <div className="inline-block p-3 bg-white rounded-2xl border border-butter-200 shadow-subtle">
                      <QRCodeSVG value={claimData.uri} size={168} />
                    </div>
                    <ManualZcashPaymentCard
                      address={claimData.treasuryAddress}
                      amountZec={claimData.feeZec}
                      memo={claimData.memo}
                      addressLabel="ZNS Treasury Address"
                    />
                  </div>
                )}

                <div className="flex items-center gap-2.5 pt-1 border-t border-butter-200">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setErrorMsg(null);
                      setClaimStep(2);
                    }}
                    className="h-11 px-4 text-xs font-bold cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                    <span>Back</span>
                  </Button>
                  <Button
                    type="button"
                    onClick={handleConfirmClaimBind}
                    isLoading={isBusy}
                    variant="primary"
                    className="flex-1 h-11 text-xs font-bold cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    <span>I&apos;ve Paid — Verify &amp; Bind</span>
                  </Button>
                </div>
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
        ) : null}
      </Modal>
    </>
  );
}
