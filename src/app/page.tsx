"use client";

import React, { useState, useEffect } from "react";
import { Navbar } from "@/components/layout/Navbar";
import { MobileNav } from "@/components/layout/MobileNav";
import { HeroSection } from "@/components/landing/HeroSection";
import { EcosystemTicker } from "@/components/landing/EcosystemTicker";
import { ShowcaseSection } from "@/components/landing/ShowcaseSection";
import { ProductListSection } from "@/components/landing/ProductListSection";
import { FAQSection } from "@/components/landing/FAQSection";
import { Footer } from "@/components/landing/Footer";
import { DashboardOverview } from "@/components/dashboard/DashboardOverview";
import { DashboardSidebar, DashboardHub } from "@/components/dashboard/DashboardSidebar";
import { TipModal } from "@/components/modals/TipModal";
import { RequestModal } from "@/components/modals/RequestModal";
import { PayLinkModal } from "@/components/modals/PayLinkModal";
import { ClaimModal } from "@/components/modals/ClaimModal";
import { LoginModal } from "@/components/auth/LoginModal";
import { ConnectedSuccessModal } from "@/components/modals/ConnectedSuccessModal";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";

export default function Home() {
  const [user, setUser] = useState<{
    name: string;
    username: string;
    profileImageUrl?: string;
    znsName?: string | null;
    referralCount?: number;
    referralRewardsZec?: number;
    referralPoints?: number;
  } | null>(null);
  const [activeHub, setActiveHub] = useState<DashboardHub>("home");
  const [receiveTab, setReceiveTab] = useState<"request" | "paylink">("request");

  // Modal open states
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [isTipOpen, setIsTipOpen] = useState(false);
  const [isRequestOpen, setIsRequestOpen] = useState(false);
  const [isPayLinkOpen, setIsPayLinkOpen] = useState(false);
  const [selectedClaimTip, setSelectedClaimTip] = useState<any | null>(null);
  const [isConnectedSuccessOpen, setIsConnectedSuccessOpen] = useState(false);

  const [refreshKey, setRefreshKey] = useState(0);

  // Check current session on mount and detect OAuth connection success
  useEffect(() => {
    // Check if user just returned from successful X OAuth connection
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("connected") === "true" || params.get("connected") === "1") {
        setIsConnectedSuccessOpen(true);
        // Clean URL cleanly without triggering page refresh
        const url = new URL(window.location.href);
        url.searchParams.delete("connected");
        window.history.replaceState({}, "", url.pathname + (url.search ? url.search : ""));
      }
    }

    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data) => {
        if (data.authenticated && data.user) {
          const raw = data.user;
          const safeName = raw.xDisplayName || raw.name || raw.xUsername || raw.username || "Creator";
          const safeUsername = raw.xUsername || raw.username || "creator";
          setUser({
            name: safeName,
            username: safeUsername,
            profileImageUrl: raw.profileImageUrl,
            znsName: raw.znsName || null,
            referralCount: typeof raw.referralCount === "number" ? raw.referralCount : 0,
            referralRewardsZec: typeof raw.referralRewardsZec === "number" ? raw.referralRewardsZec : 0,
            referralPoints: typeof raw.referralPoints === "number" ? raw.referralPoints : 0,
          });
        }
      })
      .catch((e) => console.warn("Session check error:", e));
  }, []);

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      setUser(null);
    } catch (e) {
      setUser(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-butter-100 text-brown-900">
      {/* Top Navbar (Guests) or Sidebar Shell (Authenticated App) */}
      {!user ? (
        <Navbar
          onLogin={() => setIsLoginOpen(true)}
          onOpenTip={() => setIsTipOpen(true)}
        />
      ) : (
        <ErrorBoundary fallbackTitle="Sidebar Error">
          <DashboardSidebar
            activeHub={activeHub}
            onSelectHub={setActiveHub}
            user={user}
            onLogout={handleLogout}
          />
        </ErrorBoundary>
      )}

      {/* Main View: Landing Page or Authenticated Dashboard */}
      <main className={`flex-1 ${user ? "lg:pl-56 pb-24 lg:pb-10" : "pb-16 md:pb-0"}`}>
        {!user ? (
          <div className="space-y-0">
            {/* 1. Hero Section */}
            <HeroSection onLaunchApp={() => setIsLoginOpen(true)} />

            {/* 2. Ecosystem Ticker */}
            <EcosystemTicker />

            {/* 3. Showcase Section (Scan-to-Settle Card + Split Capabilities) */}
            <ShowcaseSection onLaunchApp={() => setIsLoginOpen(true)} />

            {/* 4. Numbered Capability Rows (01 to 06) */}
            <ProductListSection
              onLaunchApp={() => setIsLoginOpen(true)}
            />

            {/* 5. 2-Column FAQ Accordion */}
            <FAQSection onLaunchApp={() => setIsLoginOpen(true)} />
          </div>
        ) : (
          <div className="py-3 sm:py-5">
            <ErrorBoundary fallbackTitle="Dashboard Rendering Error">
              <DashboardOverview
                key={refreshKey}
                user={user}
                activeHub={activeHub}
                onSelectHub={setActiveHub}
                activeReceiveTab={receiveTab}
                onSelectReceiveTab={setReceiveTab}
                onOpenTip={() => {
                  setActiveHub("send");
                  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onOpenRequest={() => {
                  setReceiveTab("request");
                  setActiveHub("receive");
                  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onOpenPayLink={() => {
                  setReceiveTab("paylink");
                  setActiveHub("receive");
                  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onOpenClaim={(tip) => setSelectedClaimTip(tip)}
                onLogout={handleLogout}
              />
            </ErrorBoundary>
          </div>
        )}
      </main>

      {/* Footer (Only on Landing Page for Guests) */}
      {!user && <Footer />}

      {/* Mobile Bottom Navigation Bar (Only in Authenticated App Mode) */}
      {user && (
        <MobileNav
          activeHub={activeHub}
          onSelectHub={setActiveHub}
        />
      )}

      {/* Authentication Login Modal */}
      <LoginModal
        isOpen={isLoginOpen}
        onClose={() => setIsLoginOpen(false)}
        onSuccess={(loggedUser) => {
          setUser(loggedUser);
        }}
      />

      {/* Payment Modals */}
      <TipModal
        isOpen={isTipOpen}
        onClose={() => {
          setIsTipOpen(false);
        }}
      />

      <RequestModal
        isOpen={isRequestOpen}
        onClose={() => {
          setIsRequestOpen(false);
        }}
      />

      <PayLinkModal
        isOpen={isPayLinkOpen}
        onClose={() => {
          setIsPayLinkOpen(false);
        }}
      />

      <ClaimModal
        isOpen={!!selectedClaimTip}
        tip={selectedClaimTip}
        onClose={() => {
          setSelectedClaimTip(null);
          setRefreshKey((k) => k + 1);
        }}
        onClaimSuccess={() => {
          // Keep modal open to show transaction hash and operation ID; reset occurs when user clicks Done
          setRefreshKey((k) => k + 1);
        }}
      />

      {/* 𝕏 Account Binding Confirmation Modal */}
      <ConnectedSuccessModal
        isOpen={isConnectedSuccessOpen}
        onClose={() => setIsConnectedSuccessOpen(false)}
        user={user}
      />
    </div>
  );
}

