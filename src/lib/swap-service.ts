import { connectToDatabase } from "@/lib/mongodb";
import { SwapOrderModel } from "@/models/SwapOrder";
import { SupportedSwapToken, SwapOrder } from "@/types/swap";

export * from "@/types/swap";

const SIDESHIFT_RETIRED_ERROR =
  "SIDESHIFT_RETIRED: Legacy SideShift cross-chain swaps have been removed. Cross-chain private payments are migrating to NEAR Confidential Intents.";

/**
 * Legacy SwapService (Retired — F05/F06/F07/M03).
 * SideShift solver integration, EVM fallback deposit addresses, unverified zecTxid settlement,
 * fire-and-forget writes, and synthetic order fabrication have all been removed.
 * Only read-only lookup of historical SwapOrder records remains.
 */
export const swapService = {
  getSupportedTokens(): SupportedSwapToken[] {
    return [];
  },

  getTokenById(_id: string): SupportedSwapToken | undefined {
    return undefined;
  },

  async createSwapOrder(_params: {
    fromTokenId: string;
    zecAmount: number;
    targetZecAddress: string;
    tipId?: string;
    zecPriceUsd?: number;
  }): Promise<SwapOrder> {
    throw new Error(SIDESHIFT_RETIRED_ERROR);
  },

  getOrder(_orderId: string): SwapOrder | null {
    return null;
  },

  async getOrderAsync(orderId: string): Promise<SwapOrder | null> {
    if (!orderId?.trim()) return null;
    try {
      await connectToDatabase();
      const doc: any = await SwapOrderModel.findOne({ orderId: orderId.trim() }).lean();
      if (!doc) return null;
      return {
        orderId: doc.orderId,
        tipId: doc.tipId,
        fromToken: doc.fromToken,
        zecAmount: doc.zecAmount,
        depositAmount: doc.depositAmount,
        depositAddress: doc.depositAddress,
        targetZecAddress: doc.targetZecAddress,
        estimatedMinutes: doc.estimatedMinutes,
        status: doc.status,
        settlementZecTxid: doc.settlementZecTxid,
        depositTxHash: doc.depositTxHash,
        createdAt: doc.createdAtMs,
        expiresAt: doc.expiresAtMs,
      };
    } catch {
      return null;
    }
  },

  updateStatus(_orderId: string, _status: SwapOrder["status"], _settlementTxid?: string): SwapOrder {
    throw new Error(SIDESHIFT_RETIRED_ERROR);
  },

  async settleOrder(
    _orderId: string,
    _opts?: string | { zecTxid?: string; evmTxHash?: string }
  ): Promise<{ order: SwapOrder; tip?: any; pending?: boolean }> {
    throw new Error(SIDESHIFT_RETIRED_ERROR);
  },

  async getOrderStatus(_orderId: string): Promise<{ order: SwapOrder; settled: boolean; tip?: any }> {
    throw new Error(SIDESHIFT_RETIRED_ERROR);
  },
};
