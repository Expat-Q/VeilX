import mongoose, { Schema, Document, Model } from "mongoose";
import { SupportedSwapToken, SwapOrderStatus } from "@/types/swap";

export type { SwapOrderStatus };

export interface ISwapOrder extends Document {
  orderId: string;
  tipId?: string;
  entityType?: "tip" | "request" | "paylink";
  entityId?: string;
  provider: "near_intents";
  fromToken: SupportedSwapToken;
  zecAmount: number;
  minAcceptableAmountZats?: number;
  depositAmount: number;
  depositAmountUnits?: string;
  depositAddress: string;
  targetZecAddress: string;
  refundAddress?: string;
  confidentialMode: boolean;
  appFeeBps: number;
  quoteSignature?: string;
  estimatedMinutes: number;
  status: SwapOrderStatus;
  settlementZecTxid?: string;
  settlementZecVout?: number;
  depositTxHash?: string;
  providerStatus?: string;
  failureReason?: string;
  createdAtMs: number;
  expiresAtMs: number;
  createdAt: Date;
  updatedAt: Date;
}

const SwapOrderSchema = new Schema<ISwapOrder>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    tipId: { type: String, index: true },
    entityType: {
      type: String,
      enum: ["tip", "request", "paylink"],
      default: "tip",
      index: true,
    },
    entityId: { type: String, index: true },
    provider: { type: String, enum: ["near_intents"], default: "near_intents" },
    fromToken: {
      id: { type: String, required: true },
      symbol: { type: String, required: true },
      name: { type: String, required: true },
      network: { type: String, required: true },
      networkName: { type: String, required: true },
      chainId: { type: Number, required: true },
      decimals: { type: Number, required: true },
      contractAddress: { type: String },
      nearAssetId: { type: String },
      icon: { type: String },
    },
    zecAmount: { type: Number, required: true },
    minAcceptableAmountZats: { type: Number },
    depositAmount: { type: Number, required: true },
    depositAmountUnits: { type: String },
    depositAddress: { type: String, required: true, index: true },
    targetZecAddress: { type: String, required: true },
    refundAddress: { type: String },
    confidentialMode: { type: Boolean, default: true },
    appFeeBps: { type: Number, default: 75 },
    quoteSignature: { type: String },
    estimatedMinutes: { type: Number, default: 2 },
    status: {
      type: String,
      enum: [
        "WAITING_DEPOSIT",
        "DETECTED",
        "CONVERTING",
        "SETTLED",
        "REFUNDED",
        "FAILED",
        "EXPIRED",
      ],
      default: "WAITING_DEPOSIT",
      index: true,
    },
    settlementZecTxid: { type: String, index: true },
    settlementZecVout: { type: Number },
    depositTxHash: { type: String, index: true },
    providerStatus: { type: String },
    failureReason: { type: String },
    createdAtMs: { type: Number, required: true },
    expiresAtMs: { type: Number, required: true, index: true },
  },
  { timestamps: true }
);

SwapOrderSchema.index({ tipId: 1, status: 1 });
SwapOrderSchema.index({ status: 1, expiresAtMs: 1 });

export const SwapOrderModel: Model<ISwapOrder> =
  mongoose.models.SwapOrder ||
  mongoose.model<ISwapOrder>("SwapOrder", SwapOrderSchema);
