"use client";

import React, { useState, useEffect } from "react";
import {
  Wallet,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  LogOut,
  Shield,
} from "lucide-react";
import {
  connectInjectedWallet,
  discoverEvmProviders,
  DiscoveredEvmProvider,
  hasInjectedProvider,
  switchOrAddNetwork,
  fetchWalletBalance,
} from "@/lib/evm-wallet";
import { truncateAddress } from "@/lib/utils";
import { SupportedSwapToken } from "@/types/swap";

interface EvmWalletCardProps {
  walletAddress: string | null;
  chainId: number | null;
  selectedToken: SupportedSwapToken;
  onConnect: (address: string, chainId: number, walletName?: string) => void;
  onDisconnect: () => void;
  onChainChange?: (newChainId: number) => void;
  onUseBalance?: (balance: string) => void;
}

export function EvmWalletCard({
  walletAddress,
  chainId,
  selectedToken,
  onConnect,
  onDisconnect,
  onChainChange,
  onUseBalance,
}: EvmWalletCardProps) {
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSwitchingChain, setIsSwitchingChain] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [hasProvider, setHasProvider] = useState(false);
  const [providers, setProviders] = useState<DiscoveredEvmProvider[]>([]);
  const [connectedWalletName, setConnectedWalletName] = useState<string | null>(null);
  const [tokenBalance, setTokenBalance] = useState<string | null>(null);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);

  useEffect(() => {
    setHasProvider(hasInjectedProvider());
    discoverEvmProviders(200).then((list) => {
      setProviders(list);
      if (list.length > 0) setHasProvider(true);
    });
  }, []);

  useEffect(() => {
    if (!walletAddress) {
      setTokenBalance(null);
      return;
    }

    let isMounted = true;
    setIsLoadingBalance(true);

    fetchWalletBalance({ address: walletAddress, token: selectedToken })
      .then((bal) => {
        if (isMounted) {
          setTokenBalance(bal);
          setIsLoadingBalance(false);
        }
      })
      .catch(() => {
        if (isMounted) setIsLoadingBalance(false);
      });

    return () => {
      isMounted = false;
    };
  }, [walletAddress, selectedToken]);

  const handleConnect = async (chosen?: DiscoveredEvmProvider) => {
    setIsConnecting(true);
    setWalletError(null);
    try {
      const res = await connectInjectedWallet(
        chosen
          ? {
              provider: chosen.provider,
              providerName: chosen.name,
              providerRdns: chosen.rdns,
            }
          : undefined
      );
      setConnectedWalletName(res.walletName);
      onConnect(res.address, res.chainId, res.walletName);
    } catch (err: any) {
      setWalletError(err?.message || "Connection was cancelled or rejected in wallet.");
    } finally {
      setIsConnecting(false);
    }
  };

  const handleSwitchNetwork = async () => {
    setIsSwitchingChain(true);
    setWalletError(null);
    try {
      await switchOrAddNetwork(selectedToken.chainId);
      if (onChainChange) onChainChange(selectedToken.chainId);
    } catch (err: any) {
      setWalletError(err?.message || "Network switch failed.");
    } finally {
      setIsSwitchingChain(false);
    }
  };

  const isWrongNetwork = Boolean(
    walletAddress && chainId && chainId !== selectedToken.chainId
  );
  const noirProvider = providers.find((p) => p.isNoir);
  const otherProviders = providers.filter((p) => !p.isNoir);

  return (
    <div className="p-3.5 bg-butter-50 border border-butter-200 rounded-2xl space-y-2.5 text-left transition-all">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-brown-950 flex items-center gap-1.5">
          <Wallet className="w-3.5 h-3.5 text-brown-700" />
          {connectedWalletName ? connectedWalletName : "EVM Wallet"}
        </span>
        {walletAddress ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/70 border border-emerald-300 px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Connected
          </span>
        ) : (
          <span className="text-[10px] text-brown-500 font-medium">
            Pay in {selectedToken.symbol} on {selectedToken.networkName}
          </span>
        )}
      </div>

      {walletError && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-[11px] text-rose-700 font-medium flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
          <span className="truncate">{walletError}</span>
        </div>
      )}

      {walletAddress ? (
        <div className="space-y-2">
          <div className="p-2.5 bg-white border border-butter-200 rounded-xl flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] uppercase font-bold text-brown-400">
                Connected Payer
              </p>
              <p className="text-xs font-mono font-bold text-brown-950 truncate">
                {truncateAddress(walletAddress, 8, 6)}
              </p>
            </div>

            <div className="text-right shrink-0">
              <p className="text-[10px] uppercase font-bold text-brown-400">
                Balance
              </p>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-mono font-bold text-brown-900">
                  {isLoadingBalance ? "..." : tokenBalance ?? "0.00"} {selectedToken.symbol}
                </span>
                {tokenBalance && parseFloat(tokenBalance) > 0 && onUseBalance && (
                  <button
                    type="button"
                    onClick={() => onUseBalance(tokenBalance)}
                    className="text-[10px] font-bold bg-butter-100 hover:bg-brown-900 hover:text-white text-brown-800 px-1.5 py-0.5 rounded transition-all"
                  >
                    MAX
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setConnectedWalletName(null);
                onDisconnect();
              }}
              className="p-1.5 rounded-lg text-brown-500 hover:text-rose-600 hover:bg-rose-50 transition-all shrink-0 ml-1"
              title="Disconnect Wallet"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>

          {isWrongNetwork ? (
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <p className="text-[11px] text-amber-900 font-medium truncate">
                  Switch to <strong>{selectedToken.networkName}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={isSwitchingChain}
                onClick={handleSwitchNetwork}
                className="shrink-0 text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-1.5 rounded-lg transition-all flex items-center gap-1"
              >
                {isSwitchingChain ? <RefreshCw className="w-3 h-3 animate-spin" /> : null}
                Switch
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium px-1">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Ready on {selectedToken.networkName}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {noirProvider ? (
            <>
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => handleConnect(noirProvider)}
                className="w-full py-2.5 px-3 bg-brown-900 text-white hover:opacity-90 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>
                  {isConnecting ? "Connecting Noir Wallet..." : "Connect Noir Wallet (Public / Incognito)"}
                </span>
              </button>
              {otherProviders.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {otherProviders.slice(0, 3).map((p) => (
                    <button
                      key={p.uuid}
                      type="button"
                      disabled={isConnecting}
                      onClick={() => handleConnect(p)}
                      className="text-[11px] font-semibold text-brown-800 bg-white border border-butter-300 hover:border-brown-900 px-3 py-1.5 rounded-xl transition-all cursor-pointer"
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              disabled={isConnecting || !hasProvider}
              onClick={() => handleConnect()}
              className="w-full py-2.5 px-3 bg-brown-900 text-white hover:opacity-90 disabled:opacity-50 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>
                {isConnecting
                  ? "Connecting Wallet..."
                  : hasProvider
                  ? "Connect Wallet (Noir / MetaMask / Rabby)"
                  : "No Browser Wallet Detected — Use QR"}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
