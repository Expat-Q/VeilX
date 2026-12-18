"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  Home,
  Send,
  Inbox,
  Clock,
  LogOut,
  ShieldCheck,
  Settings2,
} from "lucide-react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Avatar } from "@/components/ui/Avatar";
import { ConnectWalletButton } from "@/components/wallet/ConnectWalletButton";
import { ProfileSettingsModal } from "@/components/modals/ProfileSettingsModal";

export type DashboardHub = "home" | "send" | "receive" | "activity";

interface DashboardSidebarProps {
  activeHub: DashboardHub;
  onSelectHub: (hub: DashboardHub) => void;
  user: {
    name?: string;
    username?: string;
    profileImageUrl?: string;
    znsName?: string | null;
  };
  onLogout: () => void;
}

const NAV_ITEMS: { id: DashboardHub; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "send", label: "Send & Tip", icon: Send },
  { id: "receive", label: "Get Paid", icon: Inbox },
  { id: "activity", label: "Activity", icon: Clock },
];

export function DashboardSidebar({
  activeHub,
  onSelectHub,
  user,
  onLogout,
}: DashboardSidebarProps) {
  const [profileOpen, setProfileOpen] = useState(false);

  const handleNavClick = (hub: DashboardHub) => {
    onSelectHub(hub);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full justify-between bg-[#140C0E] text-[#FAF6EE] p-4 select-none">
      <div className="space-y-6">
        {/* Brand + Theme Toggle */}
        <div className="flex items-center justify-between px-1 pt-1">
          <Link href="/" className="flex items-center gap-2.5 group">
            <img
              src="/VeilX_logo.png"
              alt="VeilX"
              className="w-8 h-8 rounded-lg object-contain bg-[#FAF6EE] p-0.5 border border-[#3D282D]"
            />
            <span className="text-lg font-black tracking-tight text-[#FAF6EE]">
              VeilX
            </span>
          </Link>
          <ThemeToggle
            compact
            className="bg-[#24171A] hover:bg-[#2C1A1E] text-[#DECFA8] border border-[#3D282D]"
          />
        </div>

        {/* 4 Unified Navigation Hubs */}
        <nav aria-label="Dashboard Main" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeHub === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all cursor-pointer text-left ${
                  isActive
                    ? "bg-[#24171A] text-[#FAF6EE] border-l-2 border-[#DECFA8] shadow-sm"
                    : "text-[#BFAFB4] hover:text-[#FAF6EE] hover:bg-[#1E1315]"
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? "text-[#DECFA8]" : "text-[#967E85]"}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Wallet & Account Row */}
      <div className="pt-3 border-t border-[#2C1A1E] space-y-2.5">
        <ConnectWalletButton fullWidth popoverPlacement="top-left" />

        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl bg-[#1E1315] border border-[#2C1A1E]">
          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="flex items-center gap-2.5 min-w-0 text-left flex-1 hover:opacity-90 transition-opacity cursor-pointer"
            title="Open Profile & Viewing Key Settings"
          >
            <Avatar
              src={user?.profileImageUrl}
              name={user?.name || user?.username || "User"}
              size="sm"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#FAF6EE] truncate">
                @{user?.username || "creator"}
              </p>
              {user?.znsName ? (
                <p className="text-[11px] font-mono text-emerald-400 flex items-center gap-1 truncate">
                  <ShieldCheck className="w-3 h-3 shrink-0" />
                  <span className="truncate">{user.znsName}</span>
                </p>
              ) : (
                <p className="text-[11px] text-[#967E85] flex items-center gap-1 truncate">
                  <Settings2 className="w-3 h-3 shrink-0" />
                  <span>Profile &amp; Keys</span>
                </p>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={onLogout}
            title="Sign Out"
            aria-label="Sign Out"
            className="p-1.5 rounded-lg text-[#967E85] hover:text-rose-300 hover:bg-[#2A1C20] transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:flex lg:w-56 lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 z-30 border-r border-[#2C1A1E]">
        {sidebarContent}
      </aside>

      {/* Mobile Top Bar */}
      <header className="lg:hidden sticky top-0 z-30 bg-[#140C0E] text-[#FAF6EE] border-b border-[#2C1A1E] px-4 py-2.5 flex items-center justify-between gap-3">
        <Link href="/" className="flex items-center gap-2 shrink-0">
          <img
            src="/VeilX_logo.png"
            alt="VeilX"
            className="w-7 h-7 rounded-lg object-contain bg-[#FAF6EE] p-0.5"
          />
          <span className="text-base font-bold tracking-tight">VeilX</span>
        </Link>

        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          className="flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-full bg-[#1E1315] hover:bg-[#24171A] border border-[#2C1A1E] min-w-0 transition-colors cursor-pointer"
          title="Open Account, Wallet & Settings"
        >
          <Avatar
            src={user?.profileImageUrl}
            name={user?.name || user?.username || "User"}
            size="sm"
          />
          <span className="text-xs font-semibold text-[#FAF6EE] truncate max-w-[120px]">
            @{user?.username || "creator"}
          </span>
        </button>
      </header>

      <ProfileSettingsModal
        isOpen={profileOpen}
        onClose={() => setProfileOpen(false)}
        user={user}
        onLogout={onLogout}
      />
    </>
  );
}
