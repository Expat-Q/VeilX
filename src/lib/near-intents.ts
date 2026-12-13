import {
  OneClickService,
  OpenAPI,
  QuoteRequest,
  QuoteResponse,
  TokenResponse,
  GetExecutionStatusResponse,
  SubmitDepositTxResponse,
} from "@defuse-protocol/one-click-sdk-typescript";
import { SupportedSwapToken, SUPPORTED_SWAP_TOKENS } from "@/types/swap";

const ONE_CLICK_BASE = process.env.ONE_CLICK_API_BASE || "https://1click.chaindefuser.com";
const TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedTokens: TokenResponse[] | null = null;
let cachedTokensAt = 0;

function configureOneClickClient() {
  OpenAPI.BASE = ONE_CLICK_BASE;
  const jwt = process.env.ONE_CLICK_API_JWT || process.env.NEAR_INTENTS_JWT;
  if (jwt) {
    OpenAPI.TOKEN = jwt;
  }
}

export const nearIntents = {
  async getTokens(forceRefresh = false): Promise<TokenResponse[]> {
    if (!forceRefresh && cachedTokens && Date.now() - cachedTokensAt < TOKEN_CACHE_TTL_MS) {
      return cachedTokens;
    }
    configureOneClickClient();
    const tokens = await OneClickService.getTokens();
    cachedTokens = tokens;
    cachedTokensAt = Date.now();
    return tokens;
  },

  findZecToken(tokens: TokenResponse[]): TokenResponse | undefined {
    return tokens.find(
      (t) =>
        String(t.blockchain).toLowerCase() === "zec" ||
        t.symbol.toUpperCase() === "ZEC"
    );
  },

  findEvmToken(tokens: TokenResponse[], veilxToken: SupportedSwapToken): TokenResponse | undefined {
    const chainMap: Record<string, string> = {
      base: "base",
      arbitrum: "arb",
      ethereum: "eth",
    };
    const targetChain = chainMap[veilxToken.network] || veilxToken.network;
    const contractLower = veilxToken.contractAddress?.toLowerCase();

    return tokens.find((t) => {
      const chainMatch = String(t.blockchain).toLowerCase() === targetChain;
      if (!chainMatch) return false;
      if (contractLower && t.contractAddress) {
        return t.contractAddress.toLowerCase() === contractLower;
      }
      return t.symbol.toUpperCase() === veilxToken.symbol.toUpperCase();
    });
  },

  async requestEvmToZecQuote(params: {
    fromTokenId: string;
    zecAmount: number;
    targetZecAddress: string;
    refundEvmAddress?: string;
    dry?: boolean;
  }): Promise<{
    quoteResponse: QuoteResponse;
    fromToken: SupportedSwapToken;
    originTokenMeta: TokenResponse;
    zecTokenMeta: TokenResponse;
  }> {
    const fromToken = SUPPORTED_SWAP_TOKENS.find((t) => t.id === params.fromTokenId);
    if (!fromToken) {
      throw new Error(`UNSUPPORTED_SWAP_TOKEN: Token '${params.fromTokenId}' is not supported.`);
    }

    const tokens = await this.getTokens();
    const originTokenMeta = this.findEvmToken(tokens, fromToken);
    const zecTokenMeta = this.findZecToken(tokens);

    if (!originTokenMeta) {
      throw new Error(`ONE_CLICK_TOKEN_UNAVAILABLE: '${fromToken.symbol}' on '${fromToken.network}' is not currently listed on NEAR Intents 1Click.`);
    }
    if (!zecTokenMeta) {
      throw new Error("ONE_CLICK_ZEC_UNAVAILABLE: ZEC is not currently listed on NEAR Intents 1Click.");
    }

    const zecZats = Math.max(10000, Math.round(params.zecAmount * 1e8));
    const refundAddress =
      params.refundEvmAddress && /^0x[a-fA-F0-9]{40}$/.test(params.refundEvmAddress)
        ? params.refundEvmAddress
        : process.env.ESCROW_EVM_REFUND_ADDRESS || "0x000000000000000000000000000000000000dEaD";

    configureOneClickClient();
    const quoteResponse = await OneClickService.getQuote({
      dry: Boolean(params.dry),
      swapType: QuoteRequest.swapType.EXACT_OUTPUT,
      slippageTolerance: 100, // 1.00%
      originAsset: originTokenMeta.assetId,
      depositType: QuoteRequest.depositType.ORIGIN_CHAIN,
      destinationAsset: zecTokenMeta.assetId,
      amount: String(zecZats),
      refundTo: refundAddress,
      refundType: QuoteRequest.refundType.ORIGIN_CHAIN,
      recipient: params.targetZecAddress,
      recipientType: QuoteRequest.recipientType.DESTINATION_CHAIN,
      deadline: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      referral: "veilx",
    });

    return { quoteResponse, fromToken, originTokenMeta, zecTokenMeta };
  },

  async requestZecToEvmQuote(params: {
    toTokenId: string;
    zecAmount: number;
    recipientEvmAddress: string;
    refundZecAddress: string;
    dry?: boolean;
  }): Promise<{
    quoteResponse: QuoteResponse;
    toToken: SupportedSwapToken;
    destTokenMeta: TokenResponse;
    zecTokenMeta: TokenResponse;
  }> {
    const toToken = SUPPORTED_SWAP_TOKENS.find((t) => t.id === params.toTokenId);
    if (!toToken) {
      throw new Error(`UNSUPPORTED_SWAP_TOKEN: Token '${params.toTokenId}' is not supported.`);
    }
    if (!/^0x[a-fA-F0-9]{40}$/.test(params.recipientEvmAddress)) {
      throw new Error("INVALID_EVM_ADDRESS: Recipient EVM address must be a valid 0x... address.");
    }

    const tokens = await this.getTokens();
    const destTokenMeta = this.findEvmToken(tokens, toToken);
    const zecTokenMeta = this.findZecToken(tokens);

    if (!destTokenMeta) {
      throw new Error(`ONE_CLICK_TOKEN_UNAVAILABLE: '${toToken.symbol}' on '${toToken.network}' is not currently listed on NEAR Intents 1Click.`);
    }
    if (!zecTokenMeta) {
      throw new Error("ONE_CLICK_ZEC_UNAVAILABLE: ZEC is not currently listed on NEAR Intents 1Click.");
    }

    const zecZats = Math.max(10000, Math.round(params.zecAmount * 1e8));

    configureOneClickClient();
    const quoteResponse = await OneClickService.getQuote({
      dry: Boolean(params.dry),
      swapType: QuoteRequest.swapType.EXACT_INPUT,
      slippageTolerance: 100, // 1.00%
      originAsset: zecTokenMeta.assetId,
      depositType: QuoteRequest.depositType.ORIGIN_CHAIN,
      destinationAsset: destTokenMeta.assetId,
      amount: String(zecZats),
      refundTo: params.refundZecAddress,
      refundType: QuoteRequest.refundType.ORIGIN_CHAIN,
      recipient: params.recipientEvmAddress,
      recipientType: QuoteRequest.recipientType.DESTINATION_CHAIN,
      deadline: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
      referral: "veilx",
    });

    return { quoteResponse, toToken, destTokenMeta, zecTokenMeta };
  },

  async submitDepositTx(params: {
    txHash: string;
    depositAddress: string;
    memo?: string;
  }): Promise<SubmitDepositTxResponse> {
    configureOneClickClient();
    return OneClickService.submitDepositTx({
      txHash: params.txHash,
      depositAddress: params.depositAddress,
      memo: params.memo,
    });
  },

  async getExecutionStatus(
    depositAddress: string,
    depositMemo?: string
  ): Promise<GetExecutionStatusResponse> {
    configureOneClickClient();
    return OneClickService.getExecutionStatus(depositAddress, depositMemo);
  },
};
