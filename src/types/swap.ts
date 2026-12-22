export type SupportedSwapNetwork = "bsc" | "base" | "arbitrum" | "ethereum";
export type SupportedSwapSymbol = "USDT" | "USDC" | "BNB" | "ETH";

export interface SupportedSwapToken {
  id: string;
  symbol: SupportedSwapSymbol;
  name: string;
  network: SupportedSwapNetwork;
  networkName: string;
  chainId: number;
  decimals: number;
  contractAddress?: string;
  nearAssetId: string;
  icon?: string;
}

export const MIN_CROSS_CHAIN_USD = 2;

export const SUPPORTED_SWAP_TOKENS: SupportedSwapToken[] = [
  {
    id: "usdt-bsc",
    symbol: "USDT",
    name: "Tether USD",
    network: "bsc",
    networkName: "BNB Chain",
    chainId: 56,
    decimals: 18,
    contractAddress: "0x55d398326f99059fF775485246999027B3197955",
    nearAssetId: "nep141:bsc-0x55d398326f99059ff775485246999027b3197955.omft.near",
  },
  {
    id: "usdc-bsc",
    symbol: "USDC",
    name: "USD Coin",
    network: "bsc",
    networkName: "BNB Chain",
    chainId: 56,
    decimals: 18,
    contractAddress: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
    nearAssetId: "nep141:bsc-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omft.near",
  },
  {
    id: "bnb-bsc",
    symbol: "BNB",
    name: "BNB",
    network: "bsc",
    networkName: "BNB Chain",
    chainId: 56,
    decimals: 18,
    nearAssetId: "nep141:bsc.omft.near",
  },
  {
    id: "usdc-base",
    symbol: "USDC",
    name: "USD Coin",
    network: "base",
    networkName: "Base",
    chainId: 8453,
    decimals: 6,
    contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    nearAssetId: "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
  },
  {
    id: "usdc-arbitrum",
    symbol: "USDC",
    name: "USD Coin",
    network: "arbitrum",
    networkName: "Arbitrum One",
    chainId: 42161,
    decimals: 6,
    contractAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    nearAssetId: "nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near",
  },
  {
    id: "usdt-arbitrum",
    symbol: "USDT",
    name: "Tether USD",
    network: "arbitrum",
    networkName: "Arbitrum One",
    chainId: 42161,
    decimals: 6,
    contractAddress: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
    nearAssetId: "nep141:arb-0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9.omft.near",
  },
  {
    id: "eth-base",
    symbol: "ETH",
    name: "Ethereum",
    network: "base",
    networkName: "Base",
    chainId: 8453,
    decimals: 18,
    nearAssetId: "nep141:base.omft.near",
  },
  {
    id: "eth-ethereum",
    symbol: "ETH",
    name: "Ethereum",
    network: "ethereum",
    networkName: "Ethereum Mainnet",
    chainId: 1,
    decimals: 18,
    nearAssetId: "nep141:eth.omft.near",
  },
];

export type SwapOrderStatus =
  | "WAITING_DEPOSIT"
  | "DETECTED"
  | "CONVERTING"
  | "SETTLED"
  | "REFUNDED"
  | "FAILED"
  | "EXPIRED";

export interface SwapOrder {
  orderId: string;
  tipId?: string;
  fromToken: SupportedSwapToken;
  zecAmount: number;
  minZecAmount?: number;
  depositAmount: number;
  depositAmountUnits?: string;
  depositAddress: string;
  targetZecAddress: string;
  refundAddress?: string;
  confidential?: boolean;
  appFeeBps?: number;
  estimatedMinutes: number;
  status: SwapOrderStatus;
  settlementZecTxid?: string;
  depositTxHash?: string;
  createdAt: number;
  expiresAt: number;
}
