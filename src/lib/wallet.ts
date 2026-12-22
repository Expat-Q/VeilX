/**
 * Zcash Browser Extension & Mobile Wallet Integration
 * Uses official @noir-wallet/sdk for Noir Wallet extension interaction,
 * with fallbacks for Keystop, generic Zcash Web3 providers, and official mobile ZIP-321 deep links.
 */

import {
  getNoirWallet,
  isNoirWalletInstalled,
  detectProvider,
  ZcashClient,
} from "@noir-wallet/sdk";

export type ActiveZcashNet = "mainnet" | "testnet";

export function getActiveExpectedNetwork(): ActiveZcashNet {
  return process.env.NEXT_PUBLIC_ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";
}

export function isAddressForNetwork(address: string, net: ActiveZcashNet): boolean {
  const clean = (address || "").trim();
  if (!clean || clean === "shielded_connected") return false;
  if (net === "testnet") {
    return (
      clean.startsWith("tm") ||
      clean.startsWith("t2") ||
      clean.startsWith("utest1") ||
      clean.startsWith("zutest1") ||
      clean.startsWith("tutest1") ||
      clean.startsWith("ztestsapling1")
    );
  }
  return (
    clean.startsWith("t1") ||
    clean.startsWith("t3") ||
    clean.startsWith("u1") ||
    clean.startsWith("zu1") ||
    clean.startsWith("tu1") ||
    clean.startsWith("zs1")
  );
}

function getActiveZcashClient(): ZcashClient | null {
  if (typeof window === "undefined") return null;
  const noir = getNoirWallet();
  if (noir?.zcash) return noir.zcash;
  if ((window as any).noirwallet?.zcash) {
    return new ZcashClient((window as any).noirwallet.zcash);
  }
  return null;
}

export async function getConnectedNoirAccounts(): Promise<{
  shielded?: string;
  transparent?: string;
} | null> {
  const client = getActiveZcashClient();
  if (!client || typeof client.getAccounts !== "function") return null;
  try {
    const res = await client.getAccounts();
    if (!res) return null;
    return {
      shielded: res.shielded || res.accounts?.[0]?.addresses?.shielded,
      transparent: res.transparent || res.accounts?.[0]?.addresses?.transparent,
    };
  } catch {
    return null;
  }
}

export async function getNoirBalance(): Promise<{
  totalZec: number;
  shieldedZec: number;
  transparentZec: number;
  isLocked?: boolean;
} | null> {
  const client = getActiveZcashClient();
  if (!client || typeof client.getBalance !== "function") return null;
  try {
    const bal: any = await client.getBalance();
    const parseVal = (v: any): number => {
      if (typeof v === "number") return Number.isFinite(v) ? v : 0;
      if (typeof v === "string") {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : 0;
      }
      return 0;
    };
    const shieldedZec = parseVal(bal?.shielded ?? bal?.accounts?.[0]?.balance?.shielded);
    const transparentZec = parseVal(bal?.transparent ?? bal?.accounts?.[0]?.balance?.transparent);
    const totalZec = parseVal(bal?.total ?? shieldedZec + transparentZec);
    return { totalZec, shieldedZec, transparentZec, isLocked: false };
  } catch (err: any) {
    const msg = String(err?.message || "").toLowerCase();
    if (msg.includes("lock") || msg.includes("unlock")) {
      return { totalZec: 0, shieldedZec: 0, transparentZec: 0, isLocked: true };
    }
    return null;
  }
}

export async function disconnectNoirWallet(): Promise<void> {
  const client = getActiveZcashClient();
  if (client && typeof client.disconnect === "function") {
    await client.disconnect().catch(() => {});
  }
}

export async function signMessageWithNoir(message: string): Promise<{
  signature: string;
  pubkey?: string;
  address?: string;
}> {
  const client = getActiveZcashClient();
  if (!client || typeof client.signMessage !== "function") {
    throw new Error("NOIR_SIGN_UNAVAILABLE: Noir Wallet 2.x is required for message signing.");
  }
  // Use derived signing mode so Noir Wallet never leaks the user's transparent t1 address
  const res: any = await (client.signMessage as any)(message, { signingMode: "derived" });
  const signature = typeof res === "string" ? res : res?.signature || res?.signatureHex;
  if (!signature) {
    throw new Error("Wallet did not return a message signature.");
  }
  return {
    signature,
    pubkey: res?.pubkey || res?.publicKey || res?.publicKeyHex,
    address: res?.address,
  };
}

export async function exportNoirViewingKey(): Promise<{
  viewingKey: string;
  walletAddress?: string;
}> {
  let client = getActiveZcashClient();
  if (!client && typeof window !== "undefined") {
    await detectProvider(800).catch(() => null);
    client = getActiveZcashClient();
  }
  if (!client || typeof client.exportViewingKey !== "function") {
    throw new Error("NOIR_VK_UNAVAILABLE: Install or upgrade Noir Wallet extension to import viewing keys.");
  }

  // Always call connect() first so Noir pops up to unlock & approve the site (just like EVM wallets)
  let walletAddress: string | undefined;
  try {
    const conn = await client.connect();
    walletAddress =
      conn?.shielded ||
      conn?.accounts?.[0]?.addresses?.shielded ||
      conn?.transparent ||
      conn?.accounts?.[0]?.addresses?.transparent;
  } catch (err: any) {
    throw new Error(err?.message || "Please unlock and approve Noir Wallet to continue.");
  }

  const vk = await client.exportViewingKey();
  if (!vk || typeof vk !== "string") {
    throw new Error("Wallet did not return a viewing key.");
  }
  return { viewingKey: vk.trim(), walletAddress };
}

declare global {
  interface Window {
    noirwallet?: {
      isNoirWallet?: boolean;
      version?: string;
      zcash?: any;
    };
    noir?: {
      isNoir?: boolean;
      connect?: () => Promise<{ address: string }>;
      enable?: () => Promise<string[]>;
      sendTransaction?: (tx: {
        to: string;
        amount: string | number;
        memo?: string;
      }) => Promise<{ txid: string }>;
      request?: (args: { method: string; params?: any }) => Promise<any>;
    };
    keystop?: {
      isKeystop?: boolean;
      request: (args: { method: string; params?: any }) => Promise<any>;
    };
    zcash?: {
      isZcash?: boolean;
      request: (args: { method: string; params?: any }) => Promise<any>;
    };
    ethereum?: {
      isMetaMask?: boolean;
      isOkxWallet?: boolean;
      isRabby?: boolean;
      isCoinbaseWallet?: boolean;
      isTrust?: boolean;
      isPhantom?: boolean;
      isBraveWallet?: boolean;
      request: (args: { method: string; params?: any }) => Promise<any>;
    };
  }
}

export interface WalletDetectionResult {
  hasNoir: boolean;
  hasKeystop: boolean;
  hasZcashWeb3: boolean;
  hasMetaMaskSnap: boolean;
  hasAnyDesktopWallet: boolean;
  isMobile: boolean;
  detectedWalletName?: string;
}

export const isMobileDevice = (): boolean => {
  if (typeof window === "undefined") return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
};

export const detectAvailableWallets = (): WalletDetectionResult => {
  if (typeof window === "undefined") {
    return {
      hasNoir: false,
      hasKeystop: false,
      hasZcashWeb3: false,
      hasMetaMaskSnap: false,
      hasAnyDesktopWallet: false,
      isMobile: false,
    };
  }

  // 1. Official Noir Wallet (window.noirwallet or window.noir)
  const hasNoir =
    isNoirWalletInstalled() ||
    !!(
      (window as any).noirwallet?.isNoirWallet ||
      (window as any).noirwallet?.zcash ||
      window.noir?.isNoir ||
      typeof window.noir?.connect === "function" ||
      typeof window.noir?.request === "function"
    );

  // 2. Keystop Extension
  const hasKeystop = !!(window.keystop && window.keystop.isKeystop);

  // 3. VeilX Shielded Extension or Generic Zcash Web3 Provider
  const hasVeilXExt = !!(
    (window as any).veilx?.isVeilX || (window.zcash as any)?.isVeilX
  );
  const hasZcashWeb3 =
    hasVeilXExt ||
    !!(
      window.zcash &&
      (window.zcash.isZcash || typeof window.zcash.request === "function")
    );

  // 4. MetaMask with Snap support (Avoid generic EVM extensions like OKX/Rabby)
  const isPureMetaMask = !!(
    window.ethereum &&
    window.ethereum.isMetaMask &&
    !window.ethereum.isOkxWallet &&
    !window.ethereum.isRabby &&
    !window.ethereum.isCoinbaseWallet &&
    !window.ethereum.isTrust &&
    !window.ethereum.isPhantom &&
    !window.ethereum.isBraveWallet
  );

  const isMobile = isMobileDevice();

  let detectedWalletName: string | undefined;
  if (hasVeilXExt) detectedWalletName = "VeilX Shielded Wallet";
  else if (hasNoir) detectedWalletName = "Noir Wallet";
  else if (hasKeystop) detectedWalletName = "Keystop Wallet";
  else if (hasZcashWeb3) detectedWalletName = "Zcash Web3";
  else if (isPureMetaMask) detectedWalletName = "MetaMask Snap";

  return {
    hasNoir,
    hasKeystop,
    hasZcashWeb3,
    hasMetaMaskSnap: isPureMetaMask,
    hasAnyDesktopWallet: hasNoir || hasKeystop || hasZcashWeb3,
    isMobile,
    detectedWalletName,
  };
};

/**
 * Async detection with retry / event listener for Noir injection
 */
export async function detectNoirAsync(timeoutMs = 2000): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (isNoirWalletInstalled() || (window as any).noirwallet) return true;

  try {
    const provider = await detectProvider(timeoutMs);
    return !!provider;
  } catch {
    return detectAvailableWallets().hasNoir;
  }
}

/**
 * Connect to Noir or standard Zcash browser extension
 */
export async function connectBrowserWallet(): Promise<{
  address: string;
  walletName: string;
}> {
  if (typeof window === "undefined") {
    throw new Error("Browser window is not available");
  }

  // 1. Official Noir Wallet via SDK (with brief async provider wait if still injecting)
  try {
    let noirWallet = getNoirWallet();
    if (!noirWallet && !(window as any).noirwallet && !(window as any).veilx && !window.zcash) {
      await detectProvider(800).catch(() => null);
      noirWallet = getNoirWallet();
    }
    if (noirWallet && noirWallet.zcash) {
      const res = await noirWallet.zcash.connect();
      const addr =
        res.shielded ||
        res.transparent ||
        res.accounts?.[0]?.addresses?.shielded ||
        res.accounts?.[0]?.addresses?.transparent ||
        "shielded_connected";
      return {
        address: addr,
        walletName: (window as any).veilx?.isVeilX ? "VeilX Shielded Wallet" : "Noir Wallet",
      };
    }
  } catch (e: any) {
    if (e.message && !e.message.includes("not installed")) {
      throw new Error(e.message || "User rejected Noir connection");
    }
  }

  // 1a. VeilX Shielded Extension (window.veilx)
  if ((window as any).veilx && typeof (window as any).veilx.request === "function") {
    try {
      const accounts = await (window as any).veilx.request({ method: "zcash_requestAccounts" });
      return {
        address: Array.isArray(accounts)
          ? accounts[0]
          : accounts?.shielded || accounts?.address || "shielded_connected",
        walletName: "VeilX Shielded Wallet",
      };
    } catch (e: any) {
      throw new Error(e.message || "User rejected VeilX Wallet connection");
    }
  }

  // 1b. Direct window.noirwallet check
  if ((window as any).noirwallet?.zcash) {
    try {
      const zcashApi = new ZcashClient((window as any).noirwallet.zcash);
      const res = await zcashApi.connect();
      const addr =
        res.shielded ||
        res.transparent ||
        res.accounts?.[0]?.addresses?.shielded ||
        res.accounts?.[0]?.addresses?.transparent ||
        "shielded_connected";
      return {
        address: addr,
        walletName: (window as any).veilx?.isVeilX ? "VeilX Shielded Wallet" : "Noir Wallet",
      };
    } catch (e: any) {
      throw new Error(e.message || "User rejected Noir connection");
    }
  }

  // 1c. Legacy / alternate window.noir injection
  if (window.noir) {
    try {
      if (typeof window.noir.connect === "function") {
        const res = await window.noir.connect();
        return {
          address: res?.address || "shielded_connected",
          walletName: "Noir Extension",
        };
      } else if (typeof window.noir.request === "function") {
        const accounts = await window.noir.request({ method: "zcash_requestAccounts" });
        return {
          address: Array.isArray(accounts) ? accounts[0] : accounts?.address || "shielded_connected",
          walletName: "Noir Extension",
        };
      }
    } catch (e: any) {
      throw new Error(e.message || "User rejected Noir connection");
    }
  }

  // 2. Keystop Zcash Wallet Extension
  if (window.keystop && typeof window.keystop.request === "function") {
    try {
      const accounts = await window.keystop.request({ method: "zcash_requestAccounts" });
      return {
        address: Array.isArray(accounts) ? accounts[0] : accounts?.address || "shielded_connected",
        walletName: "Keystop Wallet",
      };
    } catch (e: any) {
      throw new Error(e.message || "User rejected Keystop connection");
    }
  }

  // 3. Generic Zcash Web3 Provider
  if (window.zcash && typeof window.zcash.request === "function") {
    try {
      const accounts = await window.zcash.request({ method: "zcash_requestAccounts" });
      return {
        address: Array.isArray(accounts) ? accounts[0] : accounts?.address || "shielded_connected",
        walletName: "Zcash Web3 Wallet",
      };
    } catch (e: any) {
      throw new Error(e.message || "User rejected wallet connection");
    }
  }

  throw new Error("NO_WALLET_DETECTED");
}

/**
 * Send and sign transaction using Noir or standard Zcash browser extension
 */
export async function sendBrowserTransaction(params: {
  to: string;
  amountZec: number | string;
  memo?: string;
}): Promise<{ txid: string }> {
  if (typeof window === "undefined") {
    throw new Error("Browser window is not available");
  }

  // ZIP-219: Block new deposits to deprecated Sapling addresses before opening wallet popup
  if (params.to.trim().startsWith("zs1") || params.to.trim().startsWith("ztestsapling1")) {
    throw new Error(
      "ZIP-219: New deposits to legacy Sapling (zs1/ztestsapling1) addresses are disabled for NU8. Use a Unified Address (u1/zu1)."
    );
  }

  // Strict network-prefix guard (Phase 1): prevent Mainnet/Testnet cross-sends before opening wallet popup
  const expectedNet = getActiveExpectedNetwork();
  if (!isAddressForNetwork(params.to, expectedNet)) {
    throw new Error(
      `NETWORK_MISMATCH: Destination address does not match active Zcash ${expectedNet} network.`
    );
  }
  const connected = await getConnectedNoirAccounts();
  const connectedAddr = connected?.shielded || connected?.transparent;
  if (connectedAddr && !isAddressForNetwork(connectedAddr, expectedNet)) {
    throw new Error(
      `NETWORK_MISMATCH: Your Noir Wallet is on the wrong network. Switch Noir Wallet to Zcash ${expectedNet} in settings.`
    );
  }

  // Zcash protocol constraint: memos are strictly supported only for shielded recipients (u1/utest1/zu1/zutest1/zs/ztestsapling).
  // Transparent addresses (t1/tm/tu1/tutest1) will cause Noir wallet extension to reject with "Invalid params: memo is only supported for shielded recipients".
  const isShielded =
    params.to.startsWith("u") || params.to.startsWith("zu") || params.to.startsWith("zs") || params.to.startsWith("ztest");
  const effectiveMemo = isShielded && params.memo?.trim() ? params.memo.trim() : undefined;

  // 1. Official Noir Wallet via SDK
  try {
    const noirWallet = getNoirWallet();
    if (noirWallet && noirWallet.zcash) {
      const txPayload: any = {
        to: params.to,
        amount: String(params.amountZec),
      };
      if (effectiveMemo) {
        txPayload.memo = effectiveMemo;
      }
      const txid = await noirWallet.zcash.sendTransaction(txPayload);
      return {
        txid: typeof txid === "string" ? txid : (txid as any)?.txid || (txid as any)?.hash || String(txid),
      };
    }
  } catch (e: any) {
    if (e.message && !e.message.includes("not installed")) {
      throw new Error(e.message || "Transaction rejected in Noir wallet");
    }
  }

  // 1b. Direct window.noirwallet zcash API
  if ((window as any).noirwallet?.zcash) {
    try {
      const zcashApi = new ZcashClient((window as any).noirwallet.zcash);
      const txPayload: any = {
        to: params.to,
        amount: String(params.amountZec),
      };
      if (effectiveMemo) {
        txPayload.memo = effectiveMemo;
      }
      const txid = await zcashApi.sendTransaction(txPayload);
      return {
        txid: typeof txid === "string" ? txid : (txid as any)?.txid || (txid as any)?.hash || String(txid),
      };
    } catch (e: any) {
      throw new Error(e.message || "Transaction rejected in Noir wallet");
    }
  }

  // 1c. Alternate window.noir object
  if (window.noir) {
    try {
      if (typeof window.noir.sendTransaction === "function") {
        const txPayload: any = {
          to: params.to,
          amount: params.amountZec,
        };
        if (effectiveMemo) {
          txPayload.memo = effectiveMemo;
        }
        const res = await window.noir.sendTransaction(txPayload);
        if (!res?.txid || typeof res.txid !== "string" || !/^[0-9a-fA-F]{64}$/.test(res.txid.trim())) {
          throw new Error("WALLET_TXID_MISSING: Wallet did not return a valid 64-character Zcash transaction ID.");
        }
        return { txid: res.txid.trim() };
      } else if (typeof window.noir.request === "function") {
        const txPayload: any = {
          to: params.to,
          amount: String(params.amountZec),
        };
        if (effectiveMemo) {
          txPayload.memo = effectiveMemo;
        }
        const txid = await window.noir.request({
          method: "zcash_sendTransaction",
          params: [txPayload],
        });
        return { txid: typeof txid === "string" ? txid : txid?.txid || txid?.hash };
      }
    } catch (e: any) {
      throw new Error(e.message || "Transaction rejected in Noir wallet");
    }
  }

  // 2. Keystop Extension
  if (window.keystop && typeof window.keystop.request === "function") {
    try {
      const txid = await window.keystop.request({
        method: "zcash_sendTransaction",
        params: [
          {
            to: params.to,
            amount: String(params.amountZec),
            memo: params.memo,
          },
        ],
      });
      return { txid: typeof txid === "string" ? txid : txid?.txid || txid?.hash };
    } catch (e: any) {
      throw new Error(e.message || "Transaction rejected in Keystop wallet");
    }
  }

  // 3. Generic Zcash Provider
  if (window.zcash && typeof window.zcash.request === "function") {
    try {
      const txid = await window.zcash.request({
        method: "zcash_sendTransaction",
        params: [
          {
            to: params.to,
            amount: String(params.amountZec),
            memo: params.memo,
          },
        ],
      });
      return { txid: typeof txid === "string" ? txid : txid?.txid || txid?.hash };
    } catch (e: any) {
      throw new Error(e.message || "Transaction rejected in wallet");
    }
  }

  throw new Error("NO_WALLET_DETECTED");
}

/**
 * Encodes a string into ZIP-321 compliant base64url format without padding (RFC 4648 §5).
 * Required by standard Zcash wallets (Zashi, Ywallet, Zecwallet) to prevent memo parsing errors.
 */
export function encodeZip321Memo(memo: string): string {
  if (typeof window !== "undefined" && typeof window.btoa === "function") {
    const bytes = new TextEncoder().encode(memo);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window
      .btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }
  return Buffer.from(memo, "utf8").toString("base64url");
}

/**
 * Builds a strict ZIP-321 compliant Zcash payment URI.
 */
export function buildZip321Uri(params: {
  address: string;
  amountZec?: number | string;
  memo?: string;
}): string {
  const isShielded = params.address.startsWith("u") || params.address.startsWith("z");
  const parts: string[] = [];
  if (params.amountZec !== undefined && params.amountZec !== "") {
    parts.push(`amount=${params.amountZec}`);
  }
  if (isShielded && params.memo && params.memo.trim()) {
    parts.push(`memo=${encodeZip321Memo(params.memo.trim())}`);
  }
  const query = parts.length > 0 ? `?${parts.join("&")}` : "";
  return `zcash:${params.address}${query}`;
}

/**
 * Generate ZODL & ZIP-321 Mobile Deep Links
 */
export function getMobileWalletDeepLinks(params: {
  address: string;
  amountZec: number | string;
  memo?: string;
}) {
  const isShielded = params.address.startsWith("u") || params.address.startsWith("z");
  const base64urlMemo = isShielded && params.memo ? encodeZip321Memo(params.memo.trim()) : "";
  const memoParam = base64urlMemo ? `&memo=${base64urlMemo}` : "";
  const standardUri = buildZip321Uri(params);
  const zodlScheme = standardUri;

  return {
    standardUri,
    zodlScheme,
  };
}
