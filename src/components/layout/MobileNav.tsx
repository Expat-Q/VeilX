"use client";

import React from "react";
import { Home, Send, Inbox, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DashboardHub } from "@/components/dashboard/DashboardSidebar";

export interface MobileNavProps {
  activeHub: DashboardHub;
  onSelectHub: (hub: DashboardHub) => void;
}

export function MobileNav({ activeHub, onSelectHub }: MobileNavProps) {
  const tabs: { id: DashboardHub; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "home", label: "Home", icon: Home },
    { id: "send", label: "Send", icon: Send },
    { id: "receive", label: "Get Paid", icon: Inbox },
    { id: "activity", label: "Activity", icon: Clock },
  ];

  return (
    <nav
      aria-label="Mobile Navigation"
      className="fixed bottom-0 left-0 right-0 z-40 lg:hidden bg-butter-100 border-t border-butter-300 px-3 pt-2 pb-4 sm:pb-3 shadow-modal"
    >
      <div className="grid grid-cols-4 gap-1 max-w-md mx-auto">
        {tabs.map(({ id, label, icon: Icon }) => {
          const isActive = activeHub === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectHub(id)}
              className={cn(
                "flex flex-col items-center justify-center py-1.5 px-2 rounded-xl transition-all duration-150 active:scale-95 touch-manipulation cursor-pointer",
                isActive
                  ? "mobile-nav-active bg-brown-900 text-white shadow-subtle font-semibold"
                  : "text-brown-600 hover:text-brown-950 hover:bg-butter-200/50 font-medium"
              )}
            >
              <Icon className={cn("w-4 h-4", isActive ? "stroke-[2.25]" : "opacity-80")} />
              <span className="text-[11px] mt-0.5 tracking-tight">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
