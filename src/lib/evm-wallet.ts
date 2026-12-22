/**
 * Client-side EVM Wallet Helper for VeilX Cross-Chain Tipping
 * Supports Noir Wallet V2 (EIP-6963 `com.zknoir`, Public & Incognito modes),
 * MetaMask, Rabby, Coinbase Wallet, Brave, and standard EIP-1193 providers.
 */

import { SupportedSwapToken } from "@/types/swap";

export interface EvmWalletState {
  isConnected: boolean;
  address: string | null;
  chainId: number | null;
  isSupportedChain: boolean;
  isConnecting: boolean;
  walletName?: string | null;
  walletRdns?: string | null;
  error: string | null;
}

export interface DiscoveredEvmProvider {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
  provider: any;
  isNoir: boolean;
}

export const NOIR_EIP6963_RDNS = "com.zknoir";

export const NETWORK_CONFIGS: Record<
  number,
  {
    chainIdHex: string;
    chainName: string;
    rpcUrls: string[];
    nativeCurrency: { name: string; symbol: string; decimals: number };
    blockExplorerUrls: string[];
  }
> = {
  56: {
    chainIdHex: "0x38",
    chainName: "BNB Smart Chain",
    rpcUrls: ["https://bsc-dataseed.binance.org", "https://bsc-dataseed1.defibit.io"],
    nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
    blockExplorerUrls: ["https://bscscan.com"],
  },
  8453: {
    chainIdHex: "0x2105",
    chainName: "Base",
    rpcUrls: ["https://mainnet.base.org"],
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    blockExplorerUrls: ["https://basescan.org"],
  },
  42161: {
    chainIdHex: "0xa4b1",
    chainName: "Arbitrum One",
    rpcUrls: ["https://arb1.arbitrum.io/rpc"],
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    blockExplorerUrls: ["https://arbiscan.io"],
  },
  1: {
    chainIdHex: "0x1",
    chainName: "Ethereum Mainnet",
    rpcUrls: ["https://cloudflare-eth.com"],
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    blockExplorerUrls: ["https://etherscan.io"],
  },
};

export function getEvmExplorerTxUrl(chainId: number, txHash: string): string {
  const base = NETWORK_CONFIGS[chainId]?.blockExplorerUrls?.[0] || "https://bscscan.com";
  return `${base}/tx/${txHash}`;
}

/**
 * Exact BigInt decimal scaling (safe for 18-decimal BSC USDT/USDC & BNB — zero float overflow)
 */
export function parseTokenUnits(amount: string | number, decimals: number): bigint {
  const str = typeof amount === "number" ? amount.toFixed(Math.min(decimals, 12)) : String(amount).trim();
  if (!str || !/^\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid token amount: ${amount}`);
  }
  const [whole, frac = ""] = str.split(".");
  const paddedFrac = frac.slice(0, decimals).padEnd(decimals, "0");
  const combined = `${whole}${paddedFrac}`.replace(/^0+/, "") || "0";
  return BigInt(combined);
}

/**
 * Exact BigInt decimal formatting back to human-readable string
 */
export function formatTokenUnits(raw: bigint, decimals: number, displayDecimals = 4): string {
  if (raw <= BigInt(0)) return "0.00";
  const str = raw.toString().padStart(decimals + 1, "0");
  const whole = str.slice(0, str.length - decimals);
  const frac = str.slice(str.length - decimals, str.length - decimals + displayDecimals).padEnd(displayDecimals, "0");
  return `${whole}.${frac}`;
}

// Track active selected EIP-1193 provider (supports explicit Noir vs MetaMask selection)
let activeEvmProvider: any = null;
let activeEvmProviderMeta: { name: string; rdns: string; isNoir: boolean } | null = null;
const discoveredProvidersMap = new Map<string, DiscoveredEvmProvider>();
let eip6963Initialized = false;

function ensureEip6963Listener() {
  if (typeof window === "undefined" || eip6963Initialized) return;
  eip6963Initialized = true;

  window.addEventListener("eip6963:announceProvider", (event: any) => {
    const detail = event?.detail;
    if (!detail?.info || !detail?.provider) return;
    const rdns = String(detail.info.rdns || "").toLowerCase();
    const name = String(detail.info.name || "EVM Wallet");
    const isNoir = rdns === NOIR_EIP6963_RDNS || name.toLowerCase().includes("noir");
    const key = detail.info.uuid || rdns || name;
    discoveredProvidersMap.set(key, {
      uuid: key,
      name,
      icon: detail.info.icon || "",
      rdns,
      provider: detail.provider,
      isNoir,
    });
  });

  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

/**
 * Discover all injected EIP-6963 EVM wallets (Noir Wallet sorted first)
 */
export async function discoverEvmProviders(waitMs = 150): Promise<DiscoveredEvmProvider[]> {
  if (typeof window === "undefined") return [];
  ensureEip6963Listener();
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }

  const list = Array.from(discoveredProvidersMap.values());

  // Fallback check if Noir injected an EVM provider directly on window.noirwallet.ethereum
  const noirEvm = (window as any).noirwallet?.ethereum;
  if (noirEvm && !list.some((p) => p.isNoir)) {
    list.unshift({
      uuid: "noir-direct",
      name: "Noir Wallet",
      icon: "",
      rdns: NOIR_EIP6963_RDNS,
      provider: noirEvm,
      isNoir: true,
    });
  }

  // Sort Noir first
  list.sort((a, b) => (a.isNoir === b.isNoir ? a.name.localeCompare(b.name) : a.isNoir ? -1 : 1));
  return list;
}

export function getActiveEvmProvider(): any {
  if (activeEvmProvider) return activeEvmProvider;
  if (typeof window === "undefined") return null;
  // Prefer Noir if already discovered
  const noir = Array.from(discoveredProvidersMap.values()).find((p) => p.isNoir);
  if (noir) return noir.provider;
  return (window as any).ethereum || null;
}

export function getActiveEvmProviderMeta() {
  return activeEvmProviderMeta;
}

export function hasInjectedProvider(): boolean {
  if (typeof window === "undefined") return false;
  ensureEip6963Listener();
  return (
    discoveredProvidersMap.size > 0 ||
    typeof (window as any).ethereum !== "undefined" ||
    typeof (window as any).noirwallet?.ethereum !== "undefined"
  );
}

/**
 * Connect to a specific EIP-6963 provider (e.g., Noir Wallet) or default injected wallet
 */
export async function connectInjectedWallet(options?: {
  preferNoir?: boolean;
  provider?: any;
  providerName?: string;
  providerRdns?: string;
}): Promise<{
  address: string;
  chainId: number;
  walletName: string;
  walletRdns: string;
  isNoir: boolean;
}> {
  const discovered = await discoverEvmProviders(150);

  let chosen: DiscoveredEvmProvider | null = null;
  if (options?.provider) {
    const rdns = (options.providerRdns || "").toLowerCase();
    const name = options.providerName || "EVM Wallet";
    chosen = {
      uuid: rdns || name,
      name,
      icon: "",
      rdns,
      provider: options.provider,
      isNoir: rdns === NOIR_EIP6963_RDNS || name.toLowerCase().includes("noir"),
    };
  } else if (options?.preferNoir) {
    chosen = discovered.find((p) => p.isNoir) || null;
    if (!chosen) {
      throw new Error("Noir Wallet EVM provider not detected. Make sure Noir Wallet V2 is installed and unlocked.");
    }
  } else if (discovered.length > 0) {
    chosen = discovered[0];
  } else if (typeof window !== "undefined" && (window as any).ethereum) {
    chosen = {
      uuid: "window-ethereum",
      name: "Browser Wallet",
      icon: "",
      rdns: "window.ethereum",
      provider: (window as any).ethereum,
      isNoir: false,
    };
  }

  if (!chosen) {
    throw new Error("No EVM wallet detected. Install Noir Wallet, MetaMask, Rabby, or Coinbase Wallet.");
  }

  const ethereum = chosen.provider;
  let accounts: string[] = [];

  if (!chosen.isNoir) {
    try {
      const permissions = await ethereum.request({
        method: "wallet_requestPermissions",
        params: [{ eth_accounts: {} }],
      });
      const accountsPermission = permissions?.find?.(
        (p: any) => p.parentCapability === "eth_accounts"
      );
      if (accountsPermission?.caveats?.[0]?.value) {
        accounts = accountsPermission.caveats[0].value;
      }
    } catch {
      // Fallback to eth_requestAccounts
    }
  }

  if (!accounts || accounts.length === 0) {
    accounts = (await ethereum.request({
      method: "eth_requestAccounts",
    })) as string[];
  }

  if (!accounts || accounts.length === 0) {
    throw new Error("No accounts found or connection was rejected.");
  }

  const chainIdHex = (await ethereum.request({
    method: "eth_chainId",
  })) as string;
  const chainId = parseInt(chainIdHex, 16);

  activeEvmProvider = ethereum;
  activeEvmProviderMeta = {
    name: chosen.name,
    rdns: chosen.rdns,
    isNoir: chosen.isNoir,
  };

  return {
    address: accounts[0],
    chainId,
    walletName: chosen.name,
    walletRdns: chosen.rdns,
    isNoir: chosen.isNoir,
  };
}

/**
 * Fetch real token or native BNB/ETH balance for connected EVM address via public RPC
 */
export async function fetchWalletBalance(params: {
  address: string;
  token: SupportedSwapToken;
}): Promise<string> {
  const { address, token } = params;
  if (!address) return "0.00";

  const isNative = !token.contractAddress && (token.symbol === "ETH" || token.symbol === "BNB");
  const config = NETWORK_CONFIGS[token.chainId];

  if (config?.rpcUrls?.length) {
    for (const rpcUrl of config.rpcUrls) {
      try {
        if (isNative) {
          const res = await fetch(rpcUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "eth_getBalance",
              params: [address, "latest"],
            }),
          });
          const data = await res.json();
          if (data?.result) {
            return formatTokenUnits(BigInt(data.result), 18, 4);
          }
        } else if (token.contractAddress) {
          const cleanAddr = address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
          const callData = `0x70a08231${cleanAddr}`;
          const res = await fetch(rpcUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "eth_call",
              params: [{ to: token.contractAddress, data: callData }, "latest"],
            }),
          });
          const data = await res.json();
          if (data?.result && data.result !== "0x") {
            return formatTokenUnits(BigInt(data.result), token.decimals, 2);
          }
        }
      } catch {
        // try next RPC
      }
    }
  }

  const ethereum = getActiveEvmProvider();
  if (ethereum) {
    try {
      if (isNative) {
        const balanceHex = await ethereum.request({
          method: "eth_getBalance",
          params: [address, "latest"],
        });
        return formatTokenUnits(BigInt(balanceHex || "0x0"), 18, 4);
      } else if (token.contractAddress) {
        const cleanAddr = address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
        const data = `0x70a08231${cleanAddr}`;
        const rawHex = await ethereum.request({
          method: "eth_call",
          params: [{ to: token.contractAddress, data }, "latest"],
        });
        if (rawHex && rawHex !== "0x") {
          return formatTokenUnits(BigInt(rawHex), token.decimals, 2);
        }
      }
    } catch (err) {
      console.warn("Provider balance query failed:", err);
    }
  }

  return "0.00";
}

/**
 * Switch or add the required network in the connected EVM wallet
 */
export async function switchOrAddNetwork(targetChainId: number, providerOverride?: any): Promise<void> {
  const ethereum = providerOverride || getActiveEvmProvider();
  if (!ethereum) return;

  const config = NETWORK_CONFIGS[targetChainId];
  if (!config) throw new Error(`Unsupported network chain ID: ${targetChainId}`);

  try {
    await ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: config.chainIdHex }],
    });
  } catch (switchError: any) {
    if (switchError.code === 4902 || switchError?.data?.originalError?.code === 4902) {
      await ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: config.chainIdHex,
            chainName: config.chainName,
            rpcUrls: config.rpcUrls,
            nativeCurrency: config.nativeCurrency,
            blockExplorerUrls: config.blockExplorerUrls,
          },
        ],
      });
    } else {
      throw switchError;
    }
  }
}

/**
 * Encodes standard ERC-20 / BEP-20 transfer(address to, uint256 amount)
 */
function encodeErc20Transfer(toAddress: string, amountRaw: bigint): string {
  const methodId = "a9059cbb";
  const cleanTo = toAddress.toLowerCase().replace(/^0x/, "");
  const paddedAddress = cleanTo.padStart(64, "0");
  const paddedAmount = amountRaw.toString(16).padStart(64, "0");
  return `0x${methodId}${paddedAddress}${paddedAmount}`;
}

/**
 * Triggers a 1-click transaction in the user's connected EVM wallet (Noir Public/Incognito, MetaMask, Rabby).
 * NOTE: Never asserts `tx.from === fromAddress` because Noir Wallet's "Send privately" / Incognito mode
 * intentionally broadcasts from a fresh Private Execution Address (PEA).
 */
export async function sendEvmPayment(params: {
  token: SupportedSwapToken;
  depositVaultAddress: string;
  depositAmount: number | string;
  depositAmountUnits?: string;
  fromAddress: string;
  providerOverride?: any;
}): Promise<string> {
  const { token, depositVaultAddress, depositAmount, depositAmountUnits, fromAddress, providerOverride } = params;

  const ethereum = providerOverride || getActiveEvmProvider();
  if (!ethereum) {
    throw new Error("No EVM wallet detected. Connect Noir Wallet, MetaMask, or a compatible Web3 extension.");
  }

  const currentChainHex = await ethereum.request({ method: "eth_chainId" });
  const currentChainId = parseInt(currentChainHex, 16);

  if (currentChainId !== token.chainId) {
    await switchOrAddNetwork(token.chainId, ethereum);
  }

  const rawAmount = depositAmountUnits
    ? BigInt(depositAmountUnits)
    : parseTokenUnits(depositAmount, token.decimals);

  const isNative = !token.contractAddress && (token.symbol === "ETH" || token.symbol === "BNB");

  if (isNative) {
    const txParams = {
      from: fromAddress,
      to: depositVaultAddress,
      value: `0x${rawAmount.toString(16)}`,
    };
    return (await ethereum.request({
      method: "eth_sendTransaction",
      params: [txParams],
    })) as string;
  }

  if (!token.contractAddress) {
    throw new Error(`Token contract address missing for ${token.symbol} on ${token.network}`);
  }

  const data = encodeErc20Transfer(depositVaultAddress, rawAmount);
  const txParams = {
    from: fromAddress,
    to: token.contractAddress,
    value: "0x0",
    data,
  };

  return (await ethereum.request({
    method: "eth_sendTransaction",
    params: [txParams],
  })) as string;
}
