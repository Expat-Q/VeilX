"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { getNoirWallet } from "@noir-wallet/sdk";
import {
  connectBrowserWallet,
  disconnectNoirWallet,
  exportNoirViewingKey,
  getActiveExpectedNetwork,
  getConnectedNoirAccounts,
  getNoirBalance,
  isAddressForNetwork,
  signMessageWithNoir,
} from "@/lib/wallet";

export interface WalletContextValue {
  connected: boolean;
  connecting: boolean;
  address: string | null;
  transparentAddress: string | null;
  walletName: string | null;
  totalZec: number | null;
  shieldedZec: number | null;
  transparentZec: number | null;
  isLocked: boolean;
  networkMismatch: boolean;
  connect: () => Promise<{ address: string; walletName: string }>;
  disconnect: () => Promise<void>;
  refreshBalance: () => Promise<void>;
  signMessage: (message: string) => Promise<{ signature: string; pubkey?: string; address?: string }>;
  exportViewingKey: () => Promise<{ viewingKey: string; walletAddress?: string }>;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [transparentAddress, setTransparentAddress] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [totalZec, setTotalZec] = useState<number | null>(null);
  const [shieldedZec, setShieldedZec] = useState<number | null>(null);
  const [transparentZec, setTransparentZec] = useState<number | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [networkMismatch, setNetworkMismatch] = useState(false);

  const syncAccountState = useCallback(async () => {
    const acc = await getConnectedNoirAccounts();
    const primary = acc?.shielded || acc?.transparent || null;
    if (!primary) {
      setConnected(false);
      setAddress(null);
      setTransparentAddress(null);
      setNetworkMismatch(false);
      return;
    }
    const expected = getActiveExpectedNetwork();
    setConnected(true);
    setAddress(primary);
    setTransparentAddress(acc?.transparent || null);
    setWalletName("Noir Wallet");
    setNetworkMismatch(!isAddressForNetwork(primary, expected));

    const bal = await getNoirBalance();
    if (bal) {
      setIsLocked(Boolean(bal.isLocked));
      setTotalZec(bal.totalZec);
      setShieldedZec(bal.shieldedZec);
      setTransparentZec(bal.transparentZec);
    }
  }, []);

  const refreshBalance = useCallback(async () => {
    const bal = await getNoirBalance();
    if (bal) {
      setIsLocked(Boolean(bal.isLocked));
      setTotalZec(bal.totalZec);
      setShieldedZec(bal.shieldedZec);
      setTransparentZec(bal.transparentZec);
    }
  }, []);

  useEffect(() => {
    syncAccountState();
    const handleNoirInit = () => {
      syncAccountState();
    };
    window.addEventListener("noirwallet#initialized", handleNoirInit);

    const noir = getNoirWallet();
    const zcash = noir?.zcash;
    const handleAccountsChanged = () => {
      syncAccountState();
    };
    const handleChainChanged = () => {
      syncAccountState();
    };

    if (zcash && typeof zcash.on === "function") {
      zcash.on("accountsChanged", handleAccountsChanged);
      zcash.on("chainChanged", handleChainChanged);
    }

    return () => {
      window.removeEventListener("noirwallet#initialized", handleNoirInit);
      if (zcash && typeof zcash.removeListener === "function") {
        zcash.removeListener("accountsChanged", handleAccountsChanged);
        zcash.removeListener("chainChanged", handleChainChanged);
      }
    };
  }, [syncAccountState]);

  const connect = useCallback(async () => {
    setConnecting(true);
    try {
      const res = await connectBrowserWallet();
      const expected = getActiveExpectedNetwork();
      setConnected(true);
      setAddress(res.address);
      setWalletName(res.walletName);
      setNetworkMismatch(
        res.address !== "shielded_connected" && !isAddressForNetwork(res.address, expected)
      );
      // Optionally hydrate transparent address & live balance without wiping a valid connection
      const acc = await getConnectedNoirAccounts().catch(() => null);
      if (acc?.transparent) {
        setTransparentAddress(acc.transparent);
      }
      await refreshBalance().catch(() => {});
      return res;
    } finally {
      setConnecting(false);
    }
  }, [refreshBalance]);

  const disconnect = useCallback(async () => {
    await disconnectNoirWallet();
    setConnected(false);
    setAddress(null);
    setTransparentAddress(null);
    setWalletName(null);
    setTotalZec(null);
    setShieldedZec(null);
    setTransparentZec(null);
    setIsLocked(false);
    setNetworkMismatch(false);
  }, []);

  return (
    <WalletContext.Provider
      value={{
        connected,
        connecting,
        address,
        transparentAddress,
        walletName,
        totalZec,
        shieldedZec,
        transparentZec,
        isLocked,
        networkMismatch,
        connect,
        disconnect,
        refreshBalance,
        signMessage: signMessageWithNoir,
        exportViewingKey: exportNoirViewingKey,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error("useWallet must be used inside <WalletProvider>");
  }
  return ctx;
}
