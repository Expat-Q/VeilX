import crypto from "crypto";
import { dbService } from "@/lib/db-service";
import { ALLOW_PAYMENT_SIMULATION } from "@/lib/zcash";
import { nearIntents } from "@/lib/near-intents";
import {
  SupportedSwapToken,
  SUPPORTED_SWAP_TOKENS,
  SwapOrder,
} from "@/types/swap";
import { connectToDatabase } from "@/lib/mongodb";
import { SwapOrderModel } from "@/models/SwapOrder";

export * from "@/types/swap";

// Global durable swap order cache across Next.js reloads and route bundles
const swapOrders: Map<string, SwapOrder> =
  (globalThis as any).__swapOrders ||
  ((globalThis as any).__swapOrders = new Map<string, SwapOrder>());

function isSimulationMode(): boolean {
  return ALLOW_PAYMENT_SIMULATION || process.env.NODE_ENV === "test";
}

function persistOrderUpdate(orderId: string, fields: Record<string, unknown>) {
  connectToDatabase()
    .then(() => SwapOrderModel.updateOne({ orderId }, { $set: fields }))
    .catch(() => {});
}

export const swapService = {
  getSupportedTokens(): SupportedSwapToken[] {
    return SUPPORTED_SWAP_TOKENS;
  },

  getTokenById(id: string): SupportedSwapToken | undefined {
    return SUPPORTED_SWAP_TOKENS.find((t) => t.id === id);
  },

  /**
   * Generates a non-custodial cross-chain swap quote via NEAR Intents 1Click
   * (EVM asset -> Transparent ZEC into VeilX's isolated per-tip t1... escrow).
   */
  async createSwapOrder(params: {
    fromTokenId: string;
    zecAmount: number;
    targetZecAddress: string;
    tipId?: string;
    zecPriceUsd?: number;
    refundEvmAddress?: string;
  }): Promise<SwapOrder> {
    const token = this.getTokenById(params.fromTokenId) || SUPPORTED_SWAP_TOKENS[0];
    const zecPriceUsd = params.zecPriceUsd && params.zecPriceUsd > 0 ? params.zecPriceUsd : 52.5;
    const totalUsdValue = params.zecAmount * zecPriceUsd;
    const bufferMultiplier = 1.012;

    let depositAmount = 0;
    if (token.symbol === "USDC" || token.symbol === "USDT") {
      depositAmount = Math.round(totalUsdValue * bufferMultiplier * 100) / 100;
    } else if (token.symbol === "ETH") {
      const estimatedEthPrice = 2800;
      depositAmount =
        Math.round(((totalUsdValue * bufferMultiplier) / estimatedEthPrice) * 100000) / 100000;
    }

    let orderId = `1click_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    let depositAddress = "";
    let depositMemo: string | undefined;
    let correlationId: string | undefined;
    let quoteSignature: string | undefined;
    let estimatedMinutes = token.network === "base" || token.network === "arbitrum" ? 2 : 8;
    let expiresAt = Date.now() + 30 * 60 * 1000;
    let provider: "near_intents_1click" | "simulation" = "near_intents_1click";

    if (isSimulationMode()) {
      provider = "simulation";
      orderId = `swap_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
      depositAddress = `0x${crypto.createHash("sha256").update(orderId).digest("hex").slice(0, 40)}`;
    } else {
      const { quoteResponse } = await nearIntents.requestEvmToZecQuote({
        fromTokenId: token.id,
        zecAmount: params.zecAmount,
        targetZecAddress: params.targetZecAddress,
        refundEvmAddress: params.refundEvmAddress,
      });

      const quote = quoteResponse.quote;
      if (!quote?.depositAddress) {
        throw new Error(
          "ONE_CLICK_QUOTE_MISSING_DEPOSIT: NEAR Intents 1Click did not return a deposit address."
        );
      }

      depositAddress = quote.depositAddress;
      depositMemo = quote.depositMemo;
      correlationId = quoteResponse.correlationId;
      quoteSignature = quoteResponse.signature;
      orderId = `1click_${quoteResponse.correlationId || crypto.randomBytes(6).toString("hex")}`;

      const parsedIn = Number(quote.amountInFormatted);
      if (Number.isFinite(parsedIn) && parsedIn > 0) {
        depositAmount = parsedIn;
      }
      if (quote.timeEstimate && quote.timeEstimate > 0) {
        estimatedMinutes = Math.max(1, Math.ceil(quote.timeEstimate / 60));
      }
      if (quote.deadline) {
        const parsedDeadline = new Date(quote.deadline).getTime();
        if (Number.isFinite(parsedDeadline) && parsedDeadline > Date.now()) {
          expiresAt = parsedDeadline;
        }
      }
    }

    const order: SwapOrder = {
      orderId,
      tipId: params.tipId,
      fromToken: token,
      zecAmount: params.zecAmount,
      depositAmount,
      depositAddress,
      targetZecAddress: params.targetZecAddress,
      estimatedMinutes,
      status: "WAITING_DEPOSIT",
      provider,
      correlationId,
      quoteSignature,
      depositMemo,
      refundAddress: params.refundEvmAddress,
      createdAt: Date.now(),
      expiresAt,
    };

    swapOrders.set(orderId, order);
    connectToDatabase()
      .then(() =>
        SwapOrderModel.create({
          ...order,
          createdAtMs: order.createdAt,
          expiresAtMs: order.expiresAt,
        })
      )
      .catch((e) => console.warn("[Swap Service] MongoDB persist notice:", e?.message || e));

    return order;
  },

  getOrder(orderId: string): SwapOrder | undefined {
    return swapOrders.get(orderId);
  },

  async getOrderAsync(orderId: string): Promise<SwapOrder | undefined> {
    const mem = swapOrders.get(orderId);
    if (mem) return mem;
    try {
      await connectToDatabase();
      const doc = await SwapOrderModel.findOne({ orderId }).lean();
      if (doc) {
        const order: SwapOrder = {
          orderId: doc.orderId,
          tipId: doc.tipId,
          fromToken: doc.fromToken as any,
          zecAmount: doc.zecAmount,
          depositAmount: doc.depositAmount,
          depositAddress: doc.depositAddress,
          targetZecAddress: doc.targetZecAddress,
          estimatedMinutes: doc.estimatedMinutes,
          status: doc.status,
          settlementZecTxid: doc.settlementZecTxid,
          depositTxHash: doc.depositTxHash,
          provider: doc.provider,
          correlationId: doc.correlationId,
          quoteSignature: doc.quoteSignature,
          depositMemo: doc.depositMemo,
          refundAddress: doc.refundAddress,
          createdAt: doc.createdAtMs,
          expiresAt: doc.expiresAtMs,
        };
        swapOrders.set(orderId, order);
        return order;
      }
    } catch {
      // ignore
    }
    return undefined;
  },

  updateStatus(orderId: string, status: SwapOrder["status"]): SwapOrder {
    let order = swapOrders.get(orderId);
    if (!order) {
      order = {
        orderId,
        fromToken: SUPPORTED_SWAP_TOKENS[0],
        depositAmount: 10,
        depositAddress: "0x742d35Cc6634C0532925a3b844Bc454e4438f44e",
        zecAmount: 0.1,
        targetZecAddress: "tmLPctKo9j49rtCSKpwEBpLBeykiTGomGQs",
        estimatedMinutes: 2,
        status,
        createdAt: Date.now(),
        expiresAt: Date.now() + 30 * 60 * 1000,
      };
    } else {
      order.status = status;
    }
    swapOrders.set(orderId, order);
    persistOrderUpdate(orderId, { status });
    return order;
  },

  /**
   * Registers EVM deposit hash with NEAR Intents 1Click and polls execution status.
   * Transitions order + linked tip to FUNDED once ZEC arrives in the isolated t1... escrow.
   */
  async settleOrder(
    orderId: string,
    params?: { zecTxid?: string; evmTxHash?: string } | string
  ): Promise<{ order: SwapOrder; tip?: any; pending?: boolean }> {
    let order = swapOrders.get(orderId);
    if (!order) {
      order = await this.getOrderAsync(orderId);
    }
    if (!order) {
      throw new Error(
        "SWAP_ORDER_NOT_FOUND: The requested cross-chain swap order does not exist or has expired."
      );
    }

    let zecTxid: string | undefined;
    let evmTxHash: string | undefined;

    if (typeof params === "string") {
      if (params.startsWith("0x")) {
        evmTxHash = params.trim();
      } else {
        zecTxid = params.trim();
      }
    } else if (params) {
      zecTxid = params.zecTxid?.trim();
      evmTxHash = params.evmTxHash?.trim();
    }

    if (evmTxHash) {
      order.depositTxHash = evmTxHash;
    }

    // 1. Explicit ZEC transaction ID provided (verified on-chain by confirmTipFunding when tipId is present)
    if (zecTxid && !zecTxid.startsWith("0x")) {
      let tip = null;
      if (order.tipId) {
        tip = await dbService.confirmTipFunding(order.tipId, zecTxid);
      }
      order.status = "SETTLED";
      order.settlementZecTxid = zecTxid;
      swapOrders.set(orderId, order);
      persistOrderUpdate(orderId, {
        status: "SETTLED",
        settlementZecTxid: zecTxid,
        depositTxHash: order.depositTxHash,
      });
      return { order, tip, pending: false };
    }

    // 2. Test / simulation mode
    if (isSimulationMode()) {
      const simZecTxid = `sim_tx_${crypto.randomBytes(28).toString("hex")}`;
      let tip = null;
      if (order.tipId) {
        tip = await dbService.confirmTipFunding(order.tipId, simZecTxid);
      }
      order.status = "SETTLED";
      order.settlementZecTxid = simZecTxid;
      swapOrders.set(orderId, order);
      persistOrderUpdate(orderId, {
        status: "SETTLED",
        settlementZecTxid: simZecTxid,
        depositTxHash: order.depositTxHash,
      });
      return { order, tip, pending: false };
    }

    // 3. Live NEAR Intents 1Click execution flow
    if (evmTxHash && order.depositAddress) {
      try {
        await nearIntents.submitDepositTx({
          txHash: evmTxHash,
          depositAddress: order.depositAddress,
          memo: order.depositMemo,
        });
      } catch (submitErr: any) {
        console.warn("[1Click] submitDepositTx notice:", submitErr?.message || submitErr);
      }
    }

    const execStatus = await nearIntents.getExecutionStatus(
      order.depositAddress,
      order.depositMemo
    );

    const statusStr = String(execStatus.status);
    if (statusStr === "SUCCESS") {
      const destTxHash =
        execStatus.swapDetails?.destinationChainTxHashes?.[0]?.hash || order.settlementZecTxid;
      if (!destTxHash) {
        throw new Error(
          "ONE_CLICK_MISSING_SETTLEMENT_TXID: 1Click reported SUCCESS without a Zcash settlement txid."
        );
      }

      let tip = null;
      if (order.tipId) {
        tip = await dbService.confirmTipFunding(order.tipId, destTxHash);
      }

      order.status = "SETTLED";
      order.settlementZecTxid = destTxHash;
      swapOrders.set(orderId, order);
      persistOrderUpdate(orderId, {
        status: "SETTLED",
        settlementZecTxid: destTxHash,
        depositTxHash: order.depositTxHash,
      });
      return { order, tip, pending: false };
    }

    if (statusStr === "REFUNDED" || statusStr === "FAILED") {
      const nextStatus: SwapOrder["status"] = statusStr === "REFUNDED" ? "REFUNDED" : "EXPIRED";
      order.status = nextStatus;
      swapOrders.set(orderId, order);
      persistOrderUpdate(orderId, {
        status: nextStatus,
        depositTxHash: order.depositTxHash,
      });
      return { order, tip: null, pending: false };
    }

    const nextStatus: SwapOrder["status"] =
      statusStr === "PENDING_DEPOSIT" && !order.depositTxHash ? "WAITING_DEPOSIT" : "CONVERTING";
    order.status = nextStatus;
    swapOrders.set(orderId, order);
    persistOrderUpdate(orderId, {
      status: nextStatus,
      depositTxHash: order.depositTxHash,
    });
    return { order, tip: null, pending: true };
  },

  /**
   * Retrieves order status and automatically checks 1Click execution completion if pending
   */
  async getOrderStatus(
    orderId: string
  ): Promise<{ order: SwapOrder; tip?: any; settled: boolean }> {
    let order = swapOrders.get(orderId);
    if (!order) {
      order = await this.getOrderAsync(orderId);
    }
    if (!order) {
      throw new Error(
        "SWAP_ORDER_NOT_FOUND: The requested cross-chain swap order does not exist or has expired."
      );
    }
    if (order.status === "SETTLED") {
      let tip = null;
      if (order.tipId) {
        tip = await dbService.getTipById(order.tipId);
      }
      return { order, tip, settled: true };
    }

    const settleRes = await this.settleOrder(orderId);
    return {
      order: settleRes.order,
      tip: settleRes.tip,
      settled: settleRes.order.status === "SETTLED",
    };
  },
};
