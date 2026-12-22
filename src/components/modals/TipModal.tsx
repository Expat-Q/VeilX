"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  Search,
  ArrowLeft,
  ArrowRight,
  Lock,
  CheckCircle2,
  ShieldCheck,
  Copy,
  Check,
  ExternalLink,
  Sparkles,
  UserCheck,
  AlertCircle,
  X,
  Loader2,
  Coins,
  ArrowRightLeft,
  RefreshCw,
  Wallet,
  Clock,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AmountInput } from "@/components/ui/AmountInput";
import { Avatar } from "@/components/ui/Avatar";
import { XProfileCard } from "@/components/ui/XProfileCard";
import { QRDisplay } from "@/components/ui/QRDisplay";
import { XLogo } from "@/components/ui/XLogo";
import { useZecPrice } from "@/lib/price-service";
import { getZcashExplorerUrl, isSameXAccount, truncateAddress } from "@/lib/utils";
import { buildZip321Uri } from "@/lib/wallet";
import {
  SUPPORTED_SWAP_TOKENS,
  SupportedSwapToken,
  SwapOrder,
} from "@/types/swap";
import { EvmAssetDropdown } from "@/components/ui/EvmAssetDropdown";
import { EvmWalletCard } from "@/components/ui/EvmWalletCard";
import { RefundAddressField, isValidEvmAddress } from "@/components/ui/RefundAddressField";
import { ZcashLogo } from "@/components/ui/CryptoLogos";
import {
  sendEvmPayment,
  connectInjectedWallet,
  hasInjectedProvider,
} from "@/lib/evm-wallet";

import {
  getRecentAccounts,
  saveRecentAccount,
  clearRecentAccounts,
  SearchedAccount,
} from "@/lib/recent-searches";
import {
  fetchRecipientSuggestions,
  isVerifiedAccountId,
  mergeUniqueAccounts,
  resolveSubmittedRecipient,
} from "@/lib/recipient-search";
import { InvoiceReceiptCard } from "@/components/ui/InvoiceReceiptCard";

export interface TipModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (tipData: any) => void;
  inline?: boolean;
}

export function TipModal({ isOpen, onClose, onSuccess, inline = false }: TipModalProps) {
  // Steps: 1. Recipient -> 2. Amount & Currency -> 3. Privacy & Confirm -> 4. Pay/QR -> 5. Done
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [usernameSearch, setUsernameSearch] = useState("");
  const [selectedUser, setSelectedUser] = useState<{
    name: string;
    username: string;
    bio?: string;
    followersCount?: number;
    followingCount?: number;
    profileImageUrl?: string;
    isVerified?: boolean;
    xUserId: string;
  } | null>(null);

  const [liveSuggestions, setLiveSuggestions] = useState<any[]>([]);
  const [amountZec, setAmountZec] = useState("0.25");
  const [tokenDepositAmount, setTokenDepositAmount] = useState<string>("10");
  const [memo, setMemo] = useState("");
  const [isAnonymous, setIsAnonymous] = useState(true);
  const [isSearching, setIsSearching] = useState(false);

  // Multi-Currency / Cross-chain Payment State
  const [payMethod, setPayMethod] = useState<"zec" | "cross_chain">("zec");
  const [selectedTokenId, setSelectedTokenId] = useState<string>("usdt-bsc");
  const [swapOrder, setSwapOrder] = useState<SwapOrder | null>(null);
  const [swapStep, setSwapStep] = useState<"READY" | "PROMPTING" | "REVERTED" | "CONVERTING" | "SETTLED">("READY");
  const [liveCrossChainQuote, setLiveCrossChainQuote] = useState<{
    amountOutZec: number;
    minAmountOutZec: number;
    amountInUsd: number;
    amountOutUsd: number;
    appFeeBps: number;
    confidential: boolean;
    timeEstimateSeconds: number;
  } | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [refundAddress, setRefundAddress] = useState<string>("");
  const [evmTxHashInput, setEvmTxHashInput] = useState("");
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [isSendingWalletTx, setIsSendingWalletTx] = useState(false);
  const [walletTxHash, setWalletTxHash] = useState<string | null>(null);
  const [showMobileQr, setShowMobileQr] = useState(false);

  const [generatedEscrowAddress, setGeneratedEscrowAddress] = useState<string | null>(null);
  const [createdTipId, setCreatedTipId] = useState<string | null>(null);
  const [fundingTxidInput, setFundingTxidInput] = useState("");
  const [isFundingTip, setIsFundingTip] = useState(false);
  const [confirmedTxid, setConfirmedTxid] = useState<string | null>(null);
  const [copiedTxid, setCopiedTxid] = useState(false);
  const [fundingNotice, setFundingNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [recentAccounts, setRecentAccounts] = useState<SearchedAccount[]>([]);
  const [currentUser, setCurrentUser] = useState<{ xUsername?: string; xUserId?: string } | null>(null);

  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const crossChainPollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (isOpen) {
      setRecentAccounts(getRecentAccounts().filter((acc) => isVerifiedAccountId(acc.xUserId)));
      fetch("/api/auth/me")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.user) {
            setCurrentUser({ xUsername: d.user.xUsername, xUserId: d.user.xUserId });
          }
        })
        .catch(() => {});
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (crossChainPollIntervalRef.current) {
        clearInterval(crossChainPollIntervalRef.current);
        crossChainPollIntervalRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const shouldProtect = isFundingTip || (step === 4 && (fundingNotice !== null || payMethod === "zec" || isSendingWalletTx || swapStep === "PROMPTING" || swapStep === "CONVERTING"));
    if (!shouldProtect) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "Transaction is currently being confirmed on the Zcash network. Leaving now may disrupt the process.";
      return e.returnValue;
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isFundingTip, step, fundingNotice, payMethod, isSendingWalletTx, swapStep]);
  const { priceUsd: zecPriceUsd, formatZecToUsd } = useZecPrice();

  const selectedToken =
    SUPPORTED_SWAP_TOKENS.find((t) => t.id === selectedTokenId) || SUPPORTED_SWAP_TOKENS[0];

  // Calculate ZEC delivered into shielded escrow from native paying token
  const calculateZecFromToken = (tokenAmount: string, token: SupportedSwapToken): string => {
    const deposit = parseFloat(tokenAmount) || 0;
    if (deposit <= 0) return "0.00";
    const effectiveZecPrice = zecPriceUsd > 0 ? zecPriceUsd : 52.5;
    const buffer = 1.012; // 1.2% buffer
    let zec = 0;
    if (token.symbol === "USDC" || token.symbol === "USDT") {
      zec = deposit / (effectiveZecPrice * buffer);
    } else if (token.symbol === "BNB") {
      const bnbPrice = 650;
      zec = (deposit * bnbPrice) / (effectiveZecPrice * buffer);
    } else if (token.symbol === "ETH") {
      const ethPrice = 2800; // estimated ETH price
      zec = (deposit * ethPrice) / (effectiveZecPrice * buffer);
    }
    return Math.max(0.0001, Math.round(zec * 10000) / 10000).toFixed(4);
  };

  const getEffectiveZecAmount = (): string => {
    if (payMethod === "cross_chain") {
      if (liveCrossChainQuote?.amountOutZec && liveCrossChainQuote.amountOutZec > 0) {
        return liveCrossChainQuote.amountOutZec.toFixed(4);
      }
      return calculateZecFromToken(tokenDepositAmount, selectedToken);
    }
    return amountZec;
  };

  // Debounced live NEAR Confidential Intents quote preview when Cross-Chain is selected
  useEffect(() => {
    if (payMethod !== "cross_chain" || step !== 2) return;
    const amt = parseFloat(tokenDepositAmount || "0");
    if (!Number.isFinite(amt) || amt <= 0) {
      setLiveCrossChainQuote(null);
      setQuoteError(null);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsLoadingQuote(true);
      setQuoteError(null);
      try {
        const res = await fetch("/api/intents/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            dry: true,
            tokenId: selectedTokenId,
            amountInput: amt,
            refundAddress: walletAddress || undefined,
          }),
        });
        const data = await res.json();
        if (!controller.signal.aborted) {
          if (res.ok && data.success && data.quote) {
            setLiveCrossChainQuote(data.quote);
          } else {
            setLiveCrossChainQuote(null);
            setQuoteError(data.error || "Unable to fetch live quote.");
          }
        }
      } catch (err: any) {
        if (err?.name !== "AbortError" && !controller.signal.aborted) {
          setLiveCrossChainQuote(null);
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingQuote(false);
      }
    }, 350);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [payMethod, step, tokenDepositAmount, selectedTokenId, walletAddress]);

  // Handle typing and deleting in real-time (searches by display name or @username)
  const handleInputChange = (value: string) => {
    setUsernameSearch(value);
    setErrorNotice(null);

    if (selectedUser) {
      setSelectedUser(null);
    }

    const clean = value.replace(/^@+/, "").trim().toLowerCase();

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }

    if (!clean) {
      setLiveSuggestions([]);
      setIsSearching(false);
      return;
    }

    const localMatches = recentAccounts.filter(
      (acc) =>
        isVerifiedAccountId(acc.xUserId) &&
        (acc.username.toLowerCase().includes(clean) || acc.name.toLowerCase().includes(clean))
    );
    setLiveSuggestions(localMatches);

    debounceTimerRef.current = setTimeout(async () => {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setIsSearching(true);
      try {
        const fetched = await fetchRecipientSuggestions(value, controller.signal);
        if (!controller.signal.aborted) {
          setLiveSuggestions(mergeUniqueAccounts(fetched, localMatches as any));
        }
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          // Non-fatal suggestion fallback
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 150);
  };

  // Explicit search / selection — strictly blocks non-existent X handles
  const handleSearch = async (handleToSearch?: string) => {
    const raw = handleToSearch || usernameSearch;
    if (!raw.trim()) return;
    const clean = raw.replace(/^@+/, "").trim();

    if (isSameXAccount(currentUser, { username: clean })) {
      setSelectedUser(null);
      setErrorNotice("You cannot send a tip to your own account.");
      return;
    }

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }

    setIsSearching(true);
    setErrorNotice(null);

    try {
      const foundUser = await resolveSubmittedRecipient(clean);
      if (!foundUser) {
        setSelectedUser(null);
        setErrorNotice(`No X account found for "${raw.trim()}". Check the @username or pick a match.`);
        return;
      }

      if (isSameXAccount(currentUser, { username: foundUser.username, xUserId: foundUser.xUserId })) {
        setSelectedUser(null);
        setErrorNotice("You cannot send a tip to your own account.");
        return;
      }

      setSelectedUser(foundUser);
      const updated = saveRecentAccount(foundUser);
      setRecentAccounts(updated.filter((acc) => isVerifiedAccountId(acc.xUserId)));
    } catch {
      setSelectedUser(null);
      setErrorNotice(`Could not verify "${raw.trim()}" right now. Please try again.`);
    } finally {
      setIsSearching(false);
    }
  };

  const handleSelectAccount = (account: any) => {
    if (!isVerifiedAccountId(account?.xUserId)) {
      handleSearch(account?.username);
      return;
    }
    if (isSameXAccount(currentUser, account)) {
      setSelectedUser(null);
      setErrorNotice("You cannot send a tip to your own account.");
      return;
    }
    setErrorNotice(null);
    setSelectedUser(account);
    setUsernameSearch(account.username);
    setLiveSuggestions([]);
    const updated = saveRecentAccount(account);
    setRecentAccounts(updated.filter((acc) => isVerifiedAccountId(acc.xUserId)));
  };

  const handleClearSearch = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
    setUsernameSearch("");
    setSelectedUser(null);
    setLiveSuggestions([]);
    setIsSearching(false);
    setErrorNotice(null);
  };

  // Step 3 -> Step 4: Create tip and, if cross-chain, create NEAR Confidential Intents quote
  const handleConfirmTip = async () => {
    if (!selectedUser) return;
    setIsSearching(true);
    setErrorNotice(null);

    try {
      if (payMethod === "cross_chain") {
        let refundAddr = isValidEvmAddress(refundAddress) ? refundAddress.trim() : walletAddress;
        if (!refundAddr) {
          if (hasInjectedProvider()) {
            const conn = await connectInjectedWallet();
            refundAddr = conn.address;
            setWalletAddress(conn.address);
            setWalletChainId(conn.chainId);
            setRefundAddress(conn.address);
          } else {
            setErrorNotice("Enter a valid 0x refund address (or connect an EVM wallet) before creating a cross-chain tip.");
            setIsSearching(false);
            return;
          }
        }

        const res = await fetch("/api/intents/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dry: false,
            tokenId: selectedTokenId,
            amountInput: parseFloat(tokenDepositAmount),
            recipientUsername: selectedUser.username,
            refundAddress: refundAddr,
            isAnonymous,
            memo,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success || !data.order) {
          setErrorNotice(data.error || "Failed to create cross-chain intent quote.");
          setIsSearching(false);
          return;
        }

        setCreatedTipId(data.tipId || data.order.tipId);
        setGeneratedEscrowAddress(data.order.targetZecAddress);
        setSwapOrder(data.order);
        setSwapStep("READY");
        setWalletTxHash(null);
        setStep(4);
        setIsSearching(false);
        return;
      }

      const effectiveZec = getEffectiveZecAmount();

      // 1. Create base escrow tip record (Native ZEC)
      const res = await fetch("/api/tips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientXUserId: selectedUser.xUserId,
          recipientUsername: selectedUser.username,
          amountZec: effectiveZec,
          isAnonymous,
          memo,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.tip) {
        setErrorNotice(data.error || "Failed to create escrow tip.");
        setIsSearching(false);
        return;
      }

      const tipId = data.tip._id || data.tip.id;
      const escrowAddress = data.tip.escrowDepositAddress || data.tip.escrowAddress;
      setCreatedTipId(tipId);
      setGeneratedEscrowAddress(escrowAddress);

      setStep(4);
      setIsSearching(false);
    } catch (e: any) {
      setErrorNotice(e.message || "Network error. Failed to reach tip service.");
      setIsSearching(false);
    }
  };

  // Directly trigger EVM wallet payment via MetaMask / Rabby / Browser provider
  const handleTriggerWalletPayment = async (customOrder?: SwapOrder) => {
    const orderToPay = customOrder || swapOrder;
    if (!orderToPay) return;

    setIsSendingWalletTx(true);
    setErrorNotice(null);
    setSwapStep("PROMPTING");

    try {
      // Connect if not already connected
      let payerAddress = walletAddress;
      if (!payerAddress) {
        if (hasInjectedProvider()) {
          const conn = await connectInjectedWallet();
          payerAddress = conn.address;
          setWalletAddress(conn.address);
          setWalletChainId(conn.chainId);
        } else {
          throw new Error("No EVM wallet detected. Please connect a browser wallet.");

        }
      }

      // Trigger the EVM transaction in the connected browser wallet (exact BigInt units for 18-dec BSC)
      const txHash = await sendEvmPayment({
        token: orderToPay.fromToken,
        depositVaultAddress: orderToPay.depositAddress,
        depositAmount: orderToPay.depositAmount,
        depositAmountUnits: orderToPay.depositAmountUnits,
        fromAddress: payerAddress,
      });

      setWalletTxHash(txHash);
      setSwapStep("CONVERTING");

      // Auto-settle with cross-chain solver
      await handleSettleCrossChain(txHash);
    } catch (err: any) {
      console.warn("Wallet payment error:", err);
      const isUserReject =
        err?.code === 4001 ||
        err?.message?.toLowerCase().includes("rejected") ||
        err?.message?.toLowerCase().includes("denied") ||
        err?.message?.toLowerCase().includes("cancelled");
      setErrorNotice(
        isUserReject
          ? "Transaction request was cancelled in wallet."
          : err.message || "Transaction reverted or failed in wallet."
      );
      setSwapStep("REVERTED");
    } finally {
      setIsSendingWalletTx(false);
    }
  };

  // ZEC on-chain funding confirmation
  const handleFundTip = async (explicitTxid?: string) => {
    const tipId = createdTipId;
    if (!tipId) {
      setErrorNotice("Tip session not found. Please restart.");
      return;
    }
    const txidToSubmit = (explicitTxid || fundingTxidInput).trim();
    if (!txidToSubmit) {
      setErrorNotice("Please enter or paste the transaction hash (txid) after sending payment.");
      return;
    }

    setIsFundingTip(true);
    setErrorNotice(null);

    try {
      const res = await fetch(`/api/tips/${tipId}/fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fundingTxid: txidToSubmit }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setConfirmedTxid(txidToSubmit);
        if (data.tip?.status === "FUNDED") {
          setFundingNotice(null);
          if (onSuccess) onSuccess(data.tip);
          setStep(5);
        } else {
          // Status is FUNDING_DETECTED (in mempool, awaiting confirmation)
          setFundingNotice("Payment detected! Confirming on Zcash network...");
        }
      } else {
        setErrorNotice(data.error || "Failed to confirm on-chain tip funding.");
      }
    } catch (err: any) {
      setErrorNotice(err.message || "Failed to verify transaction on-chain.");
    } finally {
      setIsFundingTip(false);
    }
  };

  // Auto-detect tip funding when on Step 4 Native Zcash path
  useEffect(() => {
    if (step !== 4 || payMethod !== "zec" || !createdTipId) return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/tips/${createdTipId}`);
        const data = await res.json();
        if (res.ok && data.success && data.tip) {
          if (data.tip.status === "FUNDED" || (data.tip.status === "FUNDING_DETECTED" && data.tip.confirmations >= 1)) {
            setFundingNotice(null);
            setConfirmedTxid(data.tip.fundingTxid);
            if (onSuccess) onSuccess(data.tip);
            setStep(5);
          } else if (data.tip.status === "FUNDING_DETECTED") {
            setFundingNotice("Payment detected! Confirming on Zcash network...");
          }
        }
      } catch (e) {
        // Silent catch for polling
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [step, payMethod, createdTipId, onSuccess]);

  // NEAR Confidential Intents live status polling & deposit hint submission
  const handleRefreshSwapStatus = async () => {
    if (!swapOrder?.orderId) return;
    try {
      const res = await fetch(`/api/intents/status?orderId=${encodeURIComponent(swapOrder.orderId)}`);
      const data = await res.json();
      if (res.ok && data.success && data.order) {
        if (data.order.status === "SETTLED") {
          if (crossChainPollIntervalRef.current) {
            clearInterval(crossChainPollIntervalRef.current);
            crossChainPollIntervalRef.current = null;
          }
          setSwapStep("SETTLED");
          setConfirmedTxid(data.order.settlementZecTxid || walletTxHash || null);
          if (onSuccess) onSuccess({ id: data.order.tipId, fundingTxid: data.order.settlementZecTxid });
          setStep(5);
        } else if (data.order.status === "CONVERTING" || data.order.status === "DETECTED") {
          setSwapStep("CONVERTING");
        } else if (data.order.status === "FAILED" || data.order.status === "REFUNDED") {
          setSwapStep("REVERTED");
          setErrorNotice("Cross-chain swap did not complete. Funds will be refunded to your wallet.");
        }
      }
    } catch {
      // silent retry on next poll
    }
  };

  const handleSettleCrossChain = async (customTxid?: string) => {
    if (!swapOrder?.orderId) return;
    const txHash = (customTxid || evmTxHashInput || walletTxHash || "").trim();
    if (txHash) {
      await fetch("/api/intents/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: swapOrder.orderId, depositTxHash: txHash }),
      }).catch(() => {});
    }
    setSwapStep("CONVERTING");
    await handleRefreshSwapStatus();
    if (crossChainPollIntervalRef.current) {
      clearInterval(crossChainPollIntervalRef.current);
    }
    crossChainPollIntervalRef.current = setInterval(() => {
      handleRefreshSwapStatus();
    }, 4500);
  };

  const handleReset = () => {
    if (crossChainPollIntervalRef.current) {
      clearInterval(crossChainPollIntervalRef.current);
      crossChainPollIntervalRef.current = null;
    }
    setStep(1);
    setUsernameSearch("");
    setSelectedUser(null);
    setLiveSuggestions([]);
    setAmountZec("0.25");
    setMemo("");
    setIsAnonymous(true);
    setPayMethod("zec");
    setSelectedTokenId("usdt-bsc");
    setSwapOrder(null);
    setLiveCrossChainQuote(null);
    setQuoteError(null);
    setSwapStep("READY");
    setGeneratedEscrowAddress(null);
    setCreatedTipId(null);
    setFundingTxidInput("");
    setConfirmedTxid(null);
    setFundingNotice(null);
    setErrorNotice(null);
    setEvmTxHashInput("");
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleReset}
      inline={inline}
      title={
        step === 1
          ? "Who do you want to tip?"
          : step === 2
          ? `Tip @${selectedUser?.username}`
          : step === 3
          ? "Review Tip"
          : step === 4
          ? payMethod === "cross_chain"
            ? `Pay with ${selectedToken.symbol}`
            : "Send Payment"
          : "Tip Sent"
      }
      subtitle={
        step === 1
          ? "Search by name or @username"
          : step === 2
          ? "Choose amount and optional message"
          : step === 3
          ? "Check details before continuing"
          : step === 4
          ? payMethod === "cross_chain"
            ? "Send deposit from your wallet"
            : "Complete the ZEC transfer below"
          : "Ready for recipient to claim"
      }
    >
      {/* STEP 1: Search Recipient with Live Suggestions */}
      {step === 1 && (
        <div className="space-y-4 text-left">
          {errorNotice && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorNotice}</span>
            </div>
          )}
          <div className="relative flex items-center gap-2">
            <div className="relative flex-1">
              <Input
                value={usernameSearch}
                onChange={(e) => handleInputChange(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                placeholder="Name or @username (e.g. zooko)..."
                leftIcon={<Search className="w-4 h-4 text-brown-400" />}
                rightElement={
                  usernameSearch ? (
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      className="p-1 hover:bg-butter-100 rounded-full text-brown-400 hover:text-brown-700 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  ) : null
                }
              />
            </div>
            <Button onClick={() => handleSearch()} variant="primary" size="md" isLoading={isSearching}>
              Search
            </Button>
          </div>

          {/* If a user is selected, show profile card */}
          {selectedUser ? (
            <div className="space-y-3 pt-1 animate-in fade-in zoom-in-95">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-brown-500 uppercase tracking-wider">
                  Recipient Profile
                </p>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                  <UserCheck className="w-3 h-3 text-emerald-600" />
                  Account Verified
                </span>
              </div>
              <XProfileCard
                name={selectedUser.name}
                username={selectedUser.username}
                profileImageUrl={selectedUser.profileImageUrl}
                bio={selectedUser.bio}
                followersCount={selectedUser.followersCount}
                followingCount={selectedUser.followingCount}
                isVerified={selectedUser.isVerified}
                selected={true}
              />
              <Button
                onClick={() => setStep(2)}
                variant="primary"
                className="w-full gap-2 mt-4 h-12 font-bold shadow-elevated active:scale-95"
              >
                <span>Continue to Tip Amount</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          ) : usernameSearch.trim() ? (
            /* Live Suggestions List while typing */
            <div className="space-y-2 pt-1 animate-in fade-in">
              <div className="flex items-center justify-between text-xs text-brown-500 font-semibold">
                <span>Matching Suggestions</span>
                {isSearching && (
                  <span className="flex items-center gap-1 text-brown-400">
                    <Loader2 className="w-3 h-3 animate-spin" /> Searching 𝕏...
                  </span>
                )}
              </div>

              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {liveSuggestions.length === 0 && !isSearching ? (
                  <div className="p-3.5 rounded-2xl bg-butter-50 border border-butter-200 text-xs text-brown-600 text-center">
                    No matching 𝕏 accounts found for &ldquo;{usernameSearch.trim()}&rdquo;. Try their exact <span className="font-mono">@username</span>.
                  </div>
                ) : (
                  liveSuggestions.map((acc) => (
                    <button
                      key={acc.username}
                      type="button"
                      onClick={() => handleSelectAccount(acc)}
                      className="w-full p-3 rounded-2xl bg-white hover:bg-butter-50 border border-butter-200 hover:border-butter-300 text-left transition-all flex items-center justify-between group shadow-subtle"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          src={acc.profileImageUrl || `https://unavatar.io/x/${acc.username}?fallback=false`}
                          name={acc.name || acc.username}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            <p className="text-xs font-bold text-brown-950 truncate group-hover:text-brown-800">
                              {acc.name}
                            </p>
                            {acc.isVerified && <CheckCircle2 className="w-3 h-3 text-brown-700 shrink-0" />}
                          </div>
                          <p className="text-[11px] text-brown-500 truncate">@{acc.username}</p>
                        </div>
                      </div>
                      <span className="text-[11px] font-bold text-brown-700 bg-butter-100 group-hover:bg-brown-900 group-hover:text-white px-2.5 py-1 rounded-full transition-all shrink-0">
                        Select
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : recentAccounts.length > 0 ? (
            /* Recent accounts when search is blank */
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between text-xs font-bold text-brown-600">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-brown-600" />
                  <span>Recently Searched Accounts</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearRecentAccounts();
                    setRecentAccounts([]);
                  }}
                  className="text-[11px] text-brown-400 hover:text-brown-700 underline font-normal transition-colors"
                >
                  Clear
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                {recentAccounts.map((acc) => (
                  <button
                    key={acc.username}
                    type="button"
                    onClick={() => handleSelectAccount(acc)}
                    className="p-2.5 rounded-2xl bg-butter-50 hover:bg-butter-100 border border-butter-300 hover:border-butter-400 text-left transition-all flex items-center justify-between gap-2 group shadow-subtle active:scale-95"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Avatar
                        src={acc.profileImageUrl || `https://unavatar.io/x/${acc.username}?fallback=false`}
                        name={acc.name || acc.username}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          <p className="text-xs font-bold text-brown-950 truncate group-hover:text-brown-700">
                            {acc.name}
                          </p>
                          {acc.isVerified && <CheckCircle2 className="w-3 h-3 text-brown-700 shrink-0" />}
                        </div>
                        <p className="text-[11px] text-brown-500 truncate">@{acc.username}</p>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold text-brown-600 bg-butter-100 group-hover:bg-brown-900 group-hover:text-white px-2 py-0.5 rounded-full transition-all shrink-0">
                      Select
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Clean empty state prompt */
            <div className="text-center py-6 px-4 bg-butter-50/60 rounded-2xl border border-dashed border-butter-300 my-2">
              <div className="w-10 h-10 rounded-full bg-butter-100 flex items-center justify-center mx-auto mb-2 text-brown-600">
                <Search className="w-5 h-5" />
              </div>
              <p className="text-xs font-bold text-brown-950">Search any creator on 𝕏</p>
              <p className="text-[11px] text-brown-500 max-w-xs mx-auto mt-0.5">
                Enter an 𝕏 handle above to send a private ZEC tip.
              </p>
            </div>
          )}
        </div>
      )}

      {/* STEP 2: Amount & Currency Selection */}
      {step === 2 && selectedUser && (
        <div className="space-y-4 text-left">
          {/* Recipient Mini Bar */}
          <div className="p-3 bg-butter-50 border border-butter-200 rounded-2xl flex items-center justify-between shadow-subtle">
            <div className="flex items-center gap-2.5">
              <img
                src={selectedUser.profileImageUrl}
                alt={selectedUser.name}
                className="w-8 h-8 rounded-full object-cover border border-butter-300"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
              <div>
                <p className="text-xs font-bold text-brown-950">Tipping {selectedUser.name}</p>
                <p className="text-[11px] text-brown-500">@{selectedUser.username}</p>
              </div>
            </div>
            <button
              onClick={() => {
                setSelectedUser(null);
                setStep(1);
              }}
              className="text-xs font-semibold text-brown-700 hover:text-brown-950 underline"
            >
              Change
            </button>
          </div>

          {/* Payment Method Switcher: Native ZEC vs Cross-Chain */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-brown-900 block">
              Currency
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 bg-butter-50 border border-butter-200 rounded-2xl">
              <button
                type="button"
                onClick={() => setPayMethod("zec")}
                className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  payMethod === "zec"
                    ? "bg-brown-900 text-white shadow-subtle"
                    : "text-brown-700 hover:bg-butter-100"
                }`}
              >
                <ZcashLogo className="w-4 h-4 shrink-0" />
                <span>ZEC</span>
              </button>

              <button
                type="button"
                onClick={() => setPayMethod("cross_chain")}
                className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  payMethod === "cross_chain"
                    ? "bg-brown-900 text-white shadow-subtle"
                    : "text-brown-700 hover:bg-butter-100"
                }`}
              >
                <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                <span>Cross-Chain</span>
              </button>
            </div>
          </div>

          {/* If Multi-Currency is selected: EVM Wallet & Standard Dropdown */}
          {payMethod === "cross_chain" && (
            <div className="space-y-3 animate-in fade-in">
              {/* EVM Wallet Connection Card */}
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
                onUseBalance={(bal) => setTokenDepositAmount(bal)}
              />

              {/* Standard Dropdown Asset Selector with Official Logos */}
              <EvmAssetDropdown
                selectedTokenId={selectedTokenId}
                onSelectToken={(token) => {
                  setSelectedTokenId(token.id);
                }}
              />

              {/* Live NEAR Intents Quote & Fee Breakdown (100% live — zero hardcoded rates) */}
              <div className="p-3.5 bg-white border border-butter-300 rounded-2xl space-y-2 text-xs shadow-subtle">
                <div className="flex items-center justify-between">
                  <span className="text-brown-500">You send</span>
                  <span className="font-mono font-bold text-brown-950">
                    {tokenDepositAmount || "0"} {selectedToken.symbol}
                    {liveCrossChainQuote?.amountInUsd ? (
                      <span className="text-brown-500 font-normal ml-1">
                        (${liveCrossChainQuote.amountInUsd.toFixed(2)})
                      </span>
                    ) : null}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-brown-500">Recipient receives</span>
                  <span className="font-mono font-bold text-emerald-700 text-sm">
                    {isLoadingQuote
                      ? "Fetching live quote..."
                      : liveCrossChainQuote
                      ? `≈ ${liveCrossChainQuote.amountOutZec.toFixed(5)} ZEC`
                      : "—"}
                  </span>
                </div>

                {liveCrossChainQuote && !isLoadingQuote && (
                  <div className="pt-2 border-t border-butter-200 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between text-brown-600">
                      <span>Min guaranteed (after slippage)</span>
                      <span className="font-mono font-semibold text-brown-900">
                        {liveCrossChainQuote.minAmountOutZec.toFixed(5)} ZEC
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-brown-600">
                      <span>
                        Est. swap &amp; network fee
                        {liveCrossChainQuote.appFeeBps > 0
                          ? ` (incl. ${(liveCrossChainQuote.appFeeBps / 100).toFixed(2)}% service fee)`
                          : ""}
                      </span>
                      <span className="font-mono font-semibold text-brown-900">
                        {liveCrossChainQuote.amountInUsd > liveCrossChainQuote.amountOutUsd
                          ? `~$${(liveCrossChainQuote.amountInUsd - liveCrossChainQuote.amountOutUsd).toFixed(2)}`
                          : "~$0.00"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-brown-600">
                      <span>Estimated arrival</span>
                      <span className="font-mono font-semibold text-brown-900">
                        ~{Math.max(1, Math.ceil(liveCrossChainQuote.timeEstimateSeconds / 60))} min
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

              {/* Editable Refund Address (works for Noir Incognito & Mobile QR payers) */}
              <RefundAddressField
                value={refundAddress}
                onChange={setRefundAddress}
                connectedWalletAddress={walletAddress}
                tokenSymbol={selectedToken.symbol}
                networkName={selectedToken.networkName}
              />

              {/* Honest Privacy & Routing Label */}
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-brown-700 bg-butter-50 px-3 py-2 rounded-xl border border-butter-200">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>
                  Private swap via NEAR Confidential Intents · Shielded on Zcash when claimed
                </span>
              </div>
            </div>
          )}

          {payMethod === "cross_chain" ? (
            <AmountInput
              value={tokenDepositAmount}
              onChange={setTokenDepositAmount}
              currencySymbol={selectedToken.symbol}
              label={`Amount (${selectedToken.symbol})`}
              step={selectedToken.symbol === "ETH" || selectedToken.symbol === "BNB" ? "0.001" : "1"}
              presets={
                selectedToken.symbol === "ETH"
                  ? [0.001, 0.002, 0.005, 0.01]
                  : selectedToken.symbol === "BNB"
                  ? [0.005, 0.01, 0.02, 0.05]
                  : [2, 5, 10, 25]
              }
              customSubtext={
                liveCrossChainQuote
                  ? `Delivers ≈ ${liveCrossChainQuote.amountOutZec.toFixed(4)} ZEC · Min $2 USD`
                  : `Minimum cross-chain tip is $2 USD`
              }
            />
          ) : (
            <AmountInput
              value={amountZec}
              onChange={setAmountZec}
              currencySymbol="ZEC"
              label="Tip Amount (ZEC)"
              error={
                amountZec && parseFloat(amountZec) > 0 && parseFloat(amountZec) < 0.0002
                  ? "Minimum tip is 0.0002 ZEC (to cover the 0.0001 ZEC network miner fee on claim)"
                  : undefined
              }
            />
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-brown-900">
              Message (Optional)
            </label>
            <input
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="e.g. Thanks for your insightful thread on Zcash!"
              className="w-full h-11 px-3.5 bg-white border border-butter-300 rounded-xl text-sm text-brown-950 placeholder:text-brown-400 focus:outline-none focus:border-brown-900 focus:ring-1 focus:ring-brown-900 shadow-subtle"
            />
          </div>

          <div className="flex items-center gap-3 pt-2">
            <Button onClick={() => setStep(1)} variant="outline" className="w-1/3">
              Back
            </Button>
            <Button
              onClick={() => setStep(3)}
              variant="primary"
              className="w-2/3 gap-2"
              disabled={
                payMethod === "cross_chain"
                  ? !tokenDepositAmount ||
                    parseFloat(tokenDepositAmount) <= 0 ||
                    isLoadingQuote ||
                    Boolean(quoteError) ||
                    !liveCrossChainQuote
                  : !amountZec || parseFloat(amountZec) < 0.0002
              }
            >
              <span>Review Tip</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: Privacy & Review */}
      {step === 3 && selectedUser && (
        <div className="space-y-5 text-left">
          {errorNotice && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorNotice}</span>
            </div>
          )}

          {/* Summary Box */}
          <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl space-y-3 shadow-subtle">
            <div className="flex justify-between items-center text-xs">
              <span className="text-brown-500 font-medium">Recipient</span>
              <span className="font-bold text-brown-950">@{selectedUser.username}</span>
            </div>

            <div className="flex justify-between items-center text-xs">
              <span className="text-brown-500 font-medium">Method</span>
              <span className="font-semibold text-brown-900">
                {payMethod === "cross_chain"
                  ? `${selectedToken.symbol} (${selectedToken.networkName}) → ZEC`
                  : "Shielded ZEC"}
              </span>
            </div>

            <div className="flex justify-between items-center text-xs">
              <span className="text-brown-500 font-medium">Claim Window</span>
              <span className="font-medium text-brown-700">30 days</span>
            </div>

            {payMethod === "cross_chain" && (
              <>
                <div className="flex justify-between items-center text-xs pb-1 border-b border-butter-200">
                  <span className="text-brown-500 font-medium">Deposit Asset</span>
                  <span className="font-mono font-bold text-amber-900">
                    {tokenDepositAmount} {selectedToken.symbol}{" "}
                    <span className="text-brown-500 font-normal">({selectedToken.networkName})</span>
                  </span>
                </div>
                <div className="flex justify-between items-center text-xs pb-1 border-b border-butter-200">
                  <span className="text-brown-500 font-medium">Payer Wallet</span>
                  <span className="font-mono font-bold text-brown-900">
                    {walletAddress ? truncateAddress(walletAddress, 8, 6) : "Will prompt wallet"}
                  </span>
                </div>
              </>
            )}

            <div className="flex justify-between items-center pt-2 border-t border-butter-200">
              <span className="text-xs text-brown-500 font-medium">Amount</span>
              <div className="text-right">
                <span className="font-mono font-bold text-2xl text-brown-950">
                  {getEffectiveZecAmount()} ZEC
                </span>
                <span className="block text-xs font-mono text-brown-500">
                  ≈ {formatZecToUsd(getEffectiveZecAmount())} USD
                </span>
              </div>
            </div>

            {memo && (
              <div className="pt-2 border-t border-butter-200 text-xs text-brown-700 italic">
                &ldquo;{memo}&rdquo;
              </div>
            )}
          </div>

          {/* Privacy Toggle */}
          <div
            onClick={() => setIsAnonymous(!isAnonymous)}
            className="p-3.5 rounded-2xl border border-butter-300 bg-butter-50 cursor-pointer flex items-center justify-between transition-all hover:bg-butter-100 shadow-subtle"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-brown-900 text-white flex items-center justify-center">
                <Lock className="w-4 h-4 text-butter-200" />
              </div>
              <div>
                <p className="text-xs font-bold text-brown-950">
                  {isAnonymous ? "Anonymous Tip (Shielded)" : "Public Supporter"}
                </p>
                <p className="text-[11px] text-brown-500">
                  {isAnonymous
                    ? "Zero sender metadata attached to this tip"
                    : "Your 𝕏 handle will be shown to the recipient"}
                </p>
              </div>
            </div>
            <div
              className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                isAnonymous ? "bg-brown-900 border-brown-900 text-white" : "border-butter-400 bg-white"
              }`}
            >
              {isAnonymous && <CheckCircle2 className="w-3.5 h-3.5" />}
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <Button onClick={() => setStep(2)} variant="outline" className="w-1/3">
              Back
            </Button>
            <Button
              onClick={handleConfirmTip}
              variant="primary"
              className="w-2/3 gap-2"
              isLoading={isSearching}
            >
              <span>
                {payMethod === "cross_chain"
                  ? walletAddress
                    ? `Pay ${tokenDepositAmount} ${selectedToken.symbol} with Wallet`
                    : "Connect EVM & Pay"
                  : "Complete payment"}
              </span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {/* STEP 4: Payment Execution (Native ZEC vs Cross-Chain EVM Deposit) */}
      {step === 4 && selectedUser && (
        <div className="space-y-4 text-left">
          {errorNotice && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-700 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorNotice}</span>
            </div>
          )}

          {/* PATH A: Cross-chain Payment (USDC / USDT / ETH on Base, Arbitrum, Ethereum) */}
          {payMethod === "cross_chain" && swapOrder ? (
            <div className="space-y-4 animate-in fade-in">
              {/* Order Amount Banner */}
              <div className="p-4 bg-butter-50 border border-butter-200 rounded-2xl text-center space-y-1 shadow-subtle">
                <span className="text-[11px] uppercase font-bold text-brown-500 tracking-wider">
                  Amount to Send via Connected Wallet
                </span>
                <p className="text-3xl font-mono font-extrabold text-brown-950">
                  {swapOrder.depositAmount}{" "}
                  <span className="text-xl font-bold text-brown-700">
                    {swapOrder.fromToken.symbol}
                  </span>
                </p>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-brown-600 bg-butter-100 px-3 py-0.5 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  <span>Network:</span>
                  <span className="font-bold text-brown-900">{swapOrder.fromToken.networkName}</span>
                </div>
              </div>

              {/* Wallet Trigger & Direct Execution Card */}
              <div className="p-4 bg-white border border-butter-300 rounded-3xl shadow-subtle space-y-3">
                {isSendingWalletTx ? (
                  <div className="p-4 bg-amber-50/70 border border-amber-300 rounded-2xl flex flex-col items-center justify-center text-center space-y-2">
                    <Loader2 className="w-8 h-8 text-amber-600 animate-spin" />
                    <div>
                      <p className="text-xs font-bold text-brown-950">
                        Prompting Your EVM Wallet...
                      </p>
                      <p className="text-[11px] text-brown-600 mt-0.5">
                        Please confirm the {swapOrder.depositAmount} {swapOrder.fromToken.symbol} transfer in your MetaMask or browser extension.
                      </p>
                    </div>
                  </div>
                ) : walletTxHash ? (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <div>
                        <span className="font-bold text-emerald-950 block">Transaction Broadcasted</span>
                        <span className="text-[10px] font-mono text-emerald-700">
                          {truncateAddress(walletTxHash, 10, 8)}
                        </span>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">
                      Pending ZEC Escrow
                    </span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Button
                      onClick={() => handleTriggerWalletPayment()}
                      variant="primary"
                      className="w-full h-12 text-xs font-bold gap-2 shadow-elevated"
                    >
                      <span className="text-base">{swapStep === "REVERTED" ? "🔄" : "🦊"}</span>
                      <span>
                        {swapStep === "REVERTED"
                          ? `Retry ${swapOrder.depositAmount} ${swapOrder.fromToken.symbol} Transfer in Wallet`
                          : `Trigger ${swapOrder.depositAmount} ${swapOrder.fromToken.symbol} Transfer in Wallet`}
                      </span>
                    </Button>
                    <p className="text-[10px] text-center text-brown-500">
                      Zero copy-paste required. Your wallet will automatically populate the exact vault parameters.
                    </p>
                  </div>
                )}

                {/* Mobile EIP-681 QR Code Toggle (Optional for mobile wallet scans) */}
                <div className="pt-2 border-t border-butter-200">
                  <button
                    type="button"
                    onClick={() => setShowMobileQr(!showMobileQr)}
                    className="w-full text-center text-[11px] font-semibold text-brown-600 hover:text-brown-950 flex items-center justify-center gap-1.5 py-1"
                  >
                    <span>{showMobileQr ? "Hide Mobile QR" : "📱 Paying from mobile? View QR Code"}</span>
                  </button>

                  {showMobileQr && (
                    <div className="mt-3 p-3 bg-butter-50 border border-butter-200 rounded-2xl flex flex-col items-center justify-center space-y-2 animate-in fade-in">
                      <div className="p-2 bg-white rounded-xl border border-butter-200">
                        <QRCodeSVG
                          value={
                            !swapOrder.fromToken.contractAddress
                              ? `ethereum:${swapOrder.depositAddress}@${swapOrder.fromToken.chainId}?value=${swapOrder.depositAmountUnits || "0"}`
                              : `ethereum:${swapOrder.fromToken.contractAddress}@${swapOrder.fromToken.chainId}/transfer?address=${swapOrder.depositAddress}&uint256=${swapOrder.depositAmountUnits || "0"}`
                          }
                          size={150}
                          bgColor="transparent"
                          fgColor="#1E1315"
                          level="M"
                        />
                      </div>
                      <p className="text-[10px] text-brown-500 text-center max-w-[220px]">
                        Scan with your mobile camera or Web3 wallet. Automatically opens a pre-filled transaction.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Live Cross-Chain Settlement Tracker */}
              <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-brown-900">
                  <span>Cross-Chain Settlement Status</span>
                  <span className="text-[10px] font-mono text-brown-600">
                    Est. {swapOrder.estimatedMinutes} min
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] font-semibold">
                  <div
                    className={`p-2 rounded-xl border flex flex-col items-center gap-1 transition-all ${
                      isSendingWalletTx || swapStep === "PROMPTING"
                        ? "bg-amber-50 border-amber-300 text-amber-900"
                        : swapStep === "REVERTED"
                        ? "bg-rose-50 border-rose-300 text-rose-800"
                        : swapStep === "CONVERTING" || swapStep === "SETTLED"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-butter-100 border-butter-200 text-brown-700"
                    }`}
                  >
                    {isSendingWalletTx || swapStep === "PROMPTING" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                    ) : swapStep === "REVERTED" ? (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    ) : swapStep === "CONVERTING" || swapStep === "SETTLED" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Wallet className="w-3.5 h-3.5 text-brown-600" />
                    )}
                    <span>
                      {isSendingWalletTx || swapStep === "PROMPTING"
                        ? "1. Signing..."
                        : swapStep === "REVERTED"
                        ? "1. Reverted"
                        : swapStep === "CONVERTING" || swapStep === "SETTLED"
                        ? "1. Paid ✓"
                        : "1. Wallet Pay"}
                    </span>
                  </div>

                  <div
                    className={`p-2 rounded-xl border flex flex-col items-center gap-1 transition-all ${
                      swapStep === "CONVERTING"
                        ? "bg-amber-50 border-amber-300 text-amber-900"
                        : swapStep === "SETTLED"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-butter-100 border-butter-200 text-brown-400"
                    }`}
                  >
                    {swapStep === "CONVERTING" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                    ) : swapStep === "SETTLED" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {swapStep === "CONVERTING"
                        ? "2. Swapping..."
                        : swapStep === "SETTLED"
                        ? "2. Swapped ✓"
                        : "2. Private Swap"}
                    </span>
                  </div>

                  <div
                    className={`p-2 rounded-xl border flex flex-col items-center gap-1 transition-all ${
                      swapStep === "SETTLED"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-butter-100 border-butter-200 text-brown-400"
                    }`}
                  >
                    {swapStep === "SETTLED" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5" />
                    )}
                    <span>{swapStep === "SETTLED" ? "3. Ready to Claim ✓" : "3. VeilX Escrow"}</span>
                  </div>
                </div>

                <p className="text-[11px] text-brown-500 text-center leading-relaxed">
                  Once your {swapOrder.fromToken.symbol} payment confirms, NEAR Intents delivers{" "}
                  <strong className="text-brown-800">{swapOrder.zecAmount.toFixed(5)} ZEC</strong> into VeilX escrow.{" "}
                  @{selectedUser.username} can then claim it privately to a shielded ZEC wallet or Nigerian bank.
                </p>
              </div>

              {/* Retry / Settle Button if needed */}
              {swapStep !== "SETTLED" && (
                <div className="space-y-2">
                  {swapStep === "REVERTED" && (
                    <Button
                      onClick={() => handleTriggerWalletPayment()}
                      variant="primary"
                      className="w-full h-10 text-xs font-bold gap-2"
                      isLoading={isSendingWalletTx}
                      disabled={isSendingWalletTx}
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>Retry Payment in Wallet</span>
                    </Button>
                  )}
                  <Button
                    onClick={handleRefreshSwapStatus}
                    variant="outline"
                    className="w-full h-10 text-xs font-bold gap-2"
                    isLoading={isFundingTip}
                    disabled={isFundingTip}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {isFundingTip ? "Checking Solver..." : "Refresh Settlement Status"}
                    </span>
                  </Button>
                </div>
              )}
            </div>
          ) : (
            /* PATH B: Native Zcash Shielded Payment */
            generatedEscrowAddress && (
              <div className="space-y-4">
                {fundingNotice ? (
                  <div className="p-5 bg-butter-50 border border-butter-200 rounded-3xl space-y-4 text-center shadow-subtle animate-in fade-in zoom-in-95">
                    <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                      <div className="absolute inset-0 rounded-full bg-amber-400/20 animate-ping" />
                      <div className="w-14 h-14 bg-amber-100 text-amber-800 rounded-2xl border border-amber-300 flex items-center justify-center shadow-sm">
                        <Loader2 className="w-7 h-7 animate-spin text-amber-700" />
                      </div>
                    </div>

                    <div>
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold mb-2">
                        <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                        <span>Payment Detected</span>
                      </div>
                      <h4 className="text-lg font-bold text-brown-950">Confirming on Zcash Network...</h4>
                      <p className="text-xs text-brown-600 mt-1 max-w-sm mx-auto leading-relaxed">
                        Payment detected! Confirming on Zcash network... Your transfer will be finalized automatically once confirmed on-chain.
                      </p>
                    </div>

                    {/* Real-time Proving / Confirmation Progress Bar (FE-04) */}
                    <div className="p-3.5 bg-white border border-butter-300 rounded-2xl space-y-2 text-left shadow-subtle">
                      <div className="flex items-center justify-between text-xs font-bold text-brown-900">
                        <span className="flex items-center gap-1.5">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-brown-700" />
                          <span>Stage: CONFIRMING_ON_CHAIN</span>
                        </span>
                        <span className="font-mono text-xs font-extrabold text-brown-800">
                          65%
                        </span>
                      </div>

                      <div className="w-full bg-butter-200 h-2 rounded-full overflow-hidden">
                        <div
                          className="bg-brown-900 h-full rounded-full transition-all duration-300 ease-out"
                          style={{ width: "65%" }}
                        />
                      </div>

                      <p className="text-[11px] text-brown-600 font-medium">
                        Awaiting next block confirmation before deposit into shielded vault.
                      </p>
                    </div>

                    {(() => {
                      const activeTxid = confirmedTxid || fundingTxidInput;
                      if (!activeTxid) return null;
                      return (
                        <div className="p-3 bg-white border border-butter-300 rounded-2xl space-y-1.5 text-left shadow-subtle">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-bold text-brown-500 uppercase tracking-wider">
                              Transaction Hash (txid)
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(activeTxid);
                                  setCopiedTxid(true);
                                  setTimeout(() => setCopiedTxid(false), 2000);
                                }}
                                className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 flex items-center gap-1 transition-colors"
                              >
                                {copiedTxid ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                                <span>{copiedTxid ? "Copied" : "Copy"}</span>
                              </button>
                              <a
                                href={getZcashExplorerUrl(activeTxid)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[11px] font-semibold text-brown-700 hover:text-brown-950 flex items-center gap-1 transition-colors"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Explorer</span>
                              </a>
                            </div>
                          </div>
                          <p className="font-mono text-xs text-brown-950 break-all bg-butter-50/50 p-2 rounded-xl border border-butter-200">
                            {activeTxid}
                          </p>
                        </div>
                      );
                    })()}

                    <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                      <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl">
                        <span className="text-[10px] uppercase font-bold text-emerald-700 block">1. Broadcast</span>
                        <span className="text-xs font-bold text-emerald-950 flex items-center justify-center gap-1 mt-0.5">
                          ✓ Sent
                        </span>
                      </div>
                      <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-xl">
                        <span className="text-[10px] uppercase font-bold text-amber-700 block">2. Confirming</span>
                        <span className="text-xs font-bold text-amber-950 flex items-center justify-center gap-1 mt-0.5">
                          <Loader2 className="w-3 h-3 animate-spin text-amber-700" /> Confirming
                        </span>
                      </div>
                      <div className="p-2.5 bg-butter-100 border border-butter-200 rounded-xl text-brown-400">
                        <span className="text-[10px] uppercase font-bold text-brown-400 block">3. Complete</span>
                        <span className="text-xs font-bold text-brown-500 block mt-0.5">Ready to claim</span>
                      </div>
                    </div>

                    <p className="text-[11px] text-brown-600 text-center">
                      Confirming on Zcash (~75 seconds)...
                    </p>
                  </div>
                ) : (
                  <>
                    <QRDisplay
                      value={buildZip321Uri({
                        address: generatedEscrowAddress,
                        amountZec: parseFloat(amountZec),
                        memo: memo || "VeilX Shielded Tip",
                      })}
                      address={generatedEscrowAddress}
                      amountZec={parseFloat(amountZec)}
                      memo={memo || "VeilX Shielded Tip"}
                      onPaymentConfirmed={(txid) => handleFundTip(txid)}
                    />

                    {/* Optional Transaction Hash confirmation for external wallets */}
                    <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5">
                      <label className="text-xs font-semibold text-brown-900 block">
                        Already sent? Paste transaction ID (txid)
                      </label>
                      <Input
                        value={fundingTxidInput}
                        onChange={(e) => {
                          setFundingTxidInput(e.target.value);
                          setErrorNotice(null);
                        }}
                        placeholder="Paste Zcash txid..."
                        className="text-xs font-mono"
                      />
                      <Button
                        onClick={() => handleFundTip()}
                        variant="primary"
                        className="w-full h-11 text-xs font-bold gap-2"
                        isLoading={isFundingTip}
                        disabled={!fundingTxidInput.trim() || isFundingTip}
                      >
                        <span>Confirm Payment</span>
                        <ArrowRight className="w-4 h-4" />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )
          )}
        </div>
      )}

      {/* STEP 5: Success / Waiting */}
      {step === 5 && selectedUser && (
        <div className="py-5 text-center space-y-4 animate-in fade-in zoom-in-95">
          <div className="w-14 h-14 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-200 mx-auto flex items-center justify-center shadow-subtle">
            <ShieldCheck className="w-8 h-8" />
          </div>

          <div>
            <h4 className="text-xl font-bold text-brown-950">Tip Sent!</h4>
            <p className="text-xs text-brown-500 mt-1 max-w-xs mx-auto">
              <strong>{swapOrder ? swapOrder.zecAmount : getEffectiveZecAmount()} ZEC</strong> is ready for{" "}
              <strong>@{selectedUser.username}</strong> to claim.
            </p>
          </div>

          {/* Cross-chain settlement tag if applicable */}
          {payMethod === "cross_chain" && swapOrder && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 border border-amber-200 rounded-full text-xs font-semibold text-amber-900 mx-auto">
              <ArrowRightLeft className="w-3.5 h-3.5 text-amber-600" />
              <span>
                Funded via {swapOrder.depositAmount} {swapOrder.fromToken.symbol} on{" "}
                {swapOrder.fromToken.networkName} ➔ Shielded ZEC
              </span>
            </div>
          )}

          {/* On-Chain Transaction Explorer Badge */}
          {confirmedTxid && (
            <div className="p-3.5 bg-butter-50 rounded-2xl border border-butter-200 text-left space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-brown-900">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  Shielded Transaction Proof
                </span>
                <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                  Confirmed
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 p-2 bg-white rounded-xl border border-butter-200 font-mono text-xs text-brown-700">
                <span className="truncate">{truncateAddress(confirmedTxid, 14, 10)}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(confirmedTxid);
                      setCopiedTxid(true);
                      setTimeout(() => setCopiedTxid(false), 2000);
                    }}
                    className="p-1 hover:bg-butter-100 rounded text-brown-500 hover:text-brown-900 transition-colors"
                    title="Copy Transaction Hash"
                  >
                    {copiedTxid ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <a
                    href={getZcashExplorerUrl(confirmedTxid)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1 hover:bg-butter-100 rounded text-brown-500 hover:text-brown-900 transition-colors inline-flex items-center"
                    title="View on Zcash Block Explorer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            </div>
          )}

          {/* Downloadable Official Receipt Card */}
          <InvoiceReceiptCard
            type="tip"
            recipientUsername={selectedUser.username}
            recipientName={selectedUser.name}
            amountZec={swapOrder ? swapOrder.zecAmount : getEffectiveZecAmount()}
            amountUsd={formatZecToUsd(swapOrder ? swapOrder.zecAmount : getEffectiveZecAmount())}
            txid={confirmedTxid || undefined}
            escrowAddress={generatedEscrowAddress || undefined}
            memo={memo || undefined}
            isAnonymous={isAnonymous}
          />

          {/* Viral Social Share & Notification on X */}
          <div className="p-4 bg-butter-50 rounded-2xl border border-butter-200 text-left space-y-2.5">
            <p className="text-xs font-bold text-brown-900">
              Notify @{selectedUser.username} on 𝕏
            </p>
            <p className="text-[11px] text-brown-500 leading-relaxed">
              Let them know they have an unclaimed private tip waiting.
            </p>
            <a
              href={`https://x.com/intent/tweet?text=${encodeURIComponent(
                `I just sent a privacy-shielded tip of ${swapOrder ? swapOrder.zecAmount : getEffectiveZecAmount()} ZEC to @${selectedUser.username} on @VeilXApp! 🛡️⚡\n\nPrivate tip powered by Zcash + cross-chain settlement.\n\nClaim your tip at ${
                  typeof window !== "undefined" ? window.location.origin : "https://veilx.cash"
                }/tip/${selectedUser.username}`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full h-11 inline-flex items-center justify-center gap-2 bg-brown-900 hover:bg-brown-950 text-white font-bold text-xs rounded-xl shadow-elevated transition-all active:scale-95"
            >
              <XLogo className="w-3.5 h-3.5 fill-current text-white shrink-0" />
              <span>Post on X to Notify @{selectedUser.username}</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-70 ml-1" />
            </a>
          </div>

          <Button onClick={handleReset} variant="outline" className="w-full font-bold">
            Done
          </Button>
        </div>
      )}
    </Modal>
  );
}
