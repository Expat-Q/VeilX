"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck, LogOut, Wallet, X, ExternalLink, CheckCircle2, Copy, Check } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { ViewingKeyCard } from "@/components/dashboard/ViewingKeyCard";
import { useWallet } from "@/components/wallet/WalletProvider";
import { truncateAddress } from "@/lib/utils";

interface ProfileSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    name?: string;
    username?: string;
    profileImageUrl?: string;
    znsName?: string | null;
  };
  onLogout: () => void;
}

interface XProfileDetails {
  name?: string;
  username?: string;
  bio?: string;
  profileImageUrl?: string;
  isVerified?: boolean;
  followersCount?: number;
  followingCount?: number;
}

function formatCompactCount(n?: number): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString();
}

export function ProfileSettingsModal({
  isOpen,
  onClose,
  user,
  onLogout,
}: ProfileSettingsModalProps) {
  const {
    connected,
    address,
    walletName,
    totalZec,
    shieldedZec,
    transparentZec,
    isLocked,
    connect,
    disconnect,
  } = useWallet();

  const [xProfile, setXProfile] = useState<XProfileDetails | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !user?.username) return;
    let active = true;
    setLoadingProfile(true);
    fetch(`/api/users/lookup?username=${encodeURIComponent(user.username)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d?.profile) {
          setXProfile(d.profile);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingProfile(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, user?.username]);

  if (!isOpen) return null;

  const displayName = xProfile?.name || user?.name || `@${user?.username || "creator"}`;
  const handle = xProfile?.username || user?.username || "creator";
  const avatarSrc = xProfile?.profileImageUrl || user?.profileImageUrl;

  const handleCopyAddress = () => {
    if (!address || address === "shielded_connected") return;
    navigator.clipboard.writeText(address);
    setCopiedAddr(true);
    setTimeout(() => setCopiedAddr(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Right Slide-Over Drawer */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Account & Wallet Settings"
        className="relative z-10 w-full max-w-[420px] h-full bg-[#FAF6EE] border-l border-butter-300 shadow-2xl flex flex-col text-brown-950 animate-in slide-in-from-right duration-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-butter-200 bg-white/80 backdrop-blur-sm shrink-0">
          <div>
            <h2 className="text-sm font-extrabold tracking-tight text-brown-950">
              Account &amp; Wallet
            </h2>
            <p className="text-[11px] text-brown-500">
              𝕏 identity, connected wallet &amp; viewing key
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile panel"
            className="p-2 rounded-xl text-brown-500 hover:text-brown-950 hover:bg-butter-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* 1. Sleek X Account Card */}
          <div className="bg-white border border-butter-300 rounded-2xl p-5 shadow-subtle space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5 min-w-0">
                <Avatar src={avatarSrc} name={displayName} size="lg" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="text-base font-extrabold text-brown-950 truncate">
                      {displayName}
                    </p>
                    {xProfile?.isVerified && (
                      <CheckCircle2 className="w-4 h-4 text-sky-500 shrink-0" />
                    )}
                  </div>
                  <a
                    href={`https://x.com/${handle}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-brown-500 hover:text-brown-900 transition-colors"
                  >
                    <span>@{handle}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              {user?.znsName && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-mono font-semibold shrink-0">
                  <ShieldCheck className="w-3 h-3" />
                  {user.znsName}
                </span>
              )}
            </div>

            {/* Bio */}
            {xProfile?.bio ? (
              <p className="text-xs text-brown-700 leading-relaxed whitespace-pre-line">
                {xProfile.bio}
              </p>
            ) : loadingProfile ? (
              <div className="h-3 w-3/4 bg-butter-100 rounded animate-pulse" />
            ) : null}

            {/* Followers / Following Row */}
            <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-butter-100">
              <div className="bg-butter-50/80 border border-butter-200/80 rounded-xl px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-brown-500">
                  Following
                </div>
                <div className="text-sm font-extrabold font-mono text-brown-950 mt-0.5">
                  {loadingProfile ? "…" : formatCompactCount(xProfile?.followingCount)}
                </div>
              </div>
              <div className="bg-butter-50/80 border border-butter-200/80 rounded-xl px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-brown-500">
                  Followers
                </div>
                <div className="text-sm font-extrabold font-mono text-brown-950 mt-0.5">
                  {loadingProfile ? "…" : formatCompactCount(xProfile?.followersCount)}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Connected Zcash Wallet Card */}
          <div className="bg-white border border-butter-300 rounded-2xl p-5 shadow-subtle space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-brown-800" />
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-brown-900">
                  Connected Wallet
                </h3>
              </div>
              {connected ? (
                <button
                  type="button"
                  onClick={() => disconnect()}
                  className="text-[11px] font-semibold text-rose-700 hover:text-rose-800 cursor-pointer"
                >
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => connect().catch(() => {})}
                  className="px-3 py-1 rounded-lg bg-brown-900 hover:bg-brown-950 text-butter-100 text-[11px] font-semibold cursor-pointer"
                >
                  Connect Wallet
                </button>
              )}
            </div>

            {connected ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 bg-butter-50 border border-butter-200 rounded-xl px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-brown-600">
                      {walletName || "Noir Wallet"}
                    </p>
                    <p className="text-xs font-mono text-brown-950 truncate">
                      {address && address !== "shielded_connected"
                        ? truncateAddress(address, 10, 8)
                        : "Connected"}
                    </p>
                  </div>
                  {address && address !== "shielded_connected" && (
                    <button
                      type="button"
                      onClick={handleCopyAddress}
                      className="p-1.5 rounded-lg hover:bg-butter-200 text-brown-700 cursor-pointer shrink-0"
                      title="Copy address"
                    >
                      {copiedAddr ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="bg-butter-50/80 border border-butter-200 rounded-xl px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-brown-500">
                      Shielded
                    </div>
                    <div className="text-xs font-mono font-bold text-brown-950 mt-0.5">
                      {isLocked
                        ? "Locked"
                        : shieldedZec !== null
                        ? `${shieldedZec.toFixed(4)} ZEC`
                        : totalZec !== null
                        ? `${totalZec.toFixed(4)} ZEC`
                        : "—"}
                    </div>
                  </div>
                  <div className="bg-butter-50/80 border border-butter-200 rounded-xl px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-brown-500">
                      Transparent
                    </div>
                    <div className="text-xs font-mono font-bold text-brown-950 mt-0.5">
                      {isLocked
                        ? "Locked"
                        : transparentZec !== null
                        ? `${transparentZec.toFixed(4)} ZEC`
                        : "—"}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-brown-500 leading-relaxed">
                Connect Noir Wallet on desktop for 1-click shielded tipping, live balance, and viewing key import.
              </p>
            )}
          </div>

          {/* 3. Read-Only Viewing Key Manager */}
          <ViewingKeyCard />

          {/* 4. Appearance / Theme */}
          <div className="bg-white border border-butter-300 rounded-2xl p-4 shadow-subtle flex items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-brown-900">
                Appearance
              </h3>
              <p className="text-[11px] text-brown-500 mt-0.5">
                Switch between light &amp; dark theme
              </p>
            </div>
            <ThemeToggle compact />
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-4 border-t border-butter-200 bg-white/80 backdrop-blur-sm shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onLogout();
            }}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition-all cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out of VeilX</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
