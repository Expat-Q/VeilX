import React from "react";
import { Shield, Lock, Cpu, Globe, CheckCircle, Sparkles, Binary, Zap } from "lucide-react";

export function EcosystemTicker() {
  const tickerItems = [
    { label: "ZCASH NU8 READY", icon: Cpu },
    { label: "CLIENT-SIDE HALO 2 PCZT", icon: Sparkles },
    { label: "ZCASH NAMES (.ZEC)", icon: CheckCircle },
    { label: "NOIR WALLET SDK 2.1", icon: Globe },
    { label: "𝕏 OAUTH 2.0 PKCE", icon: Lock },
    { label: "OPT-IN VIEWING KEYS (UIVK)", icon: Shield },
    { label: "ZIP-316 REV 2 (U1 / ZU1 / TU1)", icon: Binary },
    { label: "ZIP-321 MOBILE QR", icon: Zap },
  ];

  // Duplicate list to create a seamless infinite loop
  const displayItems = [...tickerItems, ...tickerItems];

  return (
    <div className="w-full border-y border-butter-300 bg-butter-100/80 py-3.5 overflow-hidden backdrop-blur-sm relative select-none">
      {/* Subtle edge fade overlays */}
      <div className="absolute left-0 top-0 bottom-0 w-12 bg-gradient-to-r from-[#FAF6EE] to-transparent z-10 pointer-events-none" />
      <div className="absolute right-0 top-0 bottom-0 w-12 bg-gradient-to-l from-[#FAF6EE] to-transparent z-10 pointer-events-none" />

      {/* Marquee Track */}
      <div className="animate-marquee flex items-center gap-8 text-[11px] sm:text-xs font-bold text-brown-900 tracking-wider uppercase">
        {displayItems.map((item, idx) => {
          const Icon = item.icon;
          return (
            <div
              key={idx}
              className="flex items-center gap-2.5 shrink-0 px-2 group cursor-default transition-colors hover:text-brown-950"
            >
              <Icon className="w-4 h-4 text-brown-800 shrink-0 group-hover:scale-110 transition-transform" />
              <span className="whitespace-nowrap">{item.label}</span>
              <span className="text-butter-400 font-bold ml-4">·</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
