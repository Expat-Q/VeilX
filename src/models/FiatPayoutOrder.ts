import mongoose, { Schema, Document, Model } from "mongoose";

export type FiatPayoutStatus =
  | "INIT"
  | "SHIELDING"
  | "ZEC_BROADCASTED"
  | "PAJ_PROCESSING"
  | "COMPLETED"
  | "FAILED"
  | "EXPIRED";

export interface IFiatPayoutOrder extends Document {
  orderId: string;
  tipId: string;
  recipientXUserId: string;
  pajOrderId?: string;
  pajDepositUa?: string; // Paj Cash shielded Zcash Unified Address (u1...)
  amountZec: number;
  estimatedNgn: number;
  appliedRate: number;
  businessFeeUsd: number;
  businessFeeBps: number;
  bankCode: string;
  bankName: string;
  maskedAccountNumber: string; // e.g. ******7213 (minimizes sensitive PII storage)
  accountName: string;
  shieldTxid?: string;
  status: FiatPayoutStatus;
  failureReason?: string;
  expiresAt: Date; // Hard 90-minute guard (before Paj's 2-hour shared-address reclaim)
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const FiatPayoutOrderSchema = new Schema<IFiatPayoutOrder>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    tipId: { type: String, required: true, index: true },
    recipientXUserId: { type: String, required: true, index: true },
    pajOrderId: { type: String, unique: true, sparse: true, index: true },
    pajDepositUa: { type: String },
    amountZec: { type: Number, required: true },
    estimatedNgn: { type: Number, required: true },
    appliedRate: { type: Number, required: true },
    businessFeeUsd: { type: Number, default: 0 },
    businessFeeBps: { type: Number, default: 75 },
    bankCode: { type: String, required: true },
    bankName: { type: String, required: true },
    maskedAccountNumber: { type: String, required: true },
    accountName: { type: String, required: true },
    shieldTxid: { type: String, index: true },
    status: {
      type: String,
      enum: ["INIT", "SHIELDING", "ZEC_BROADCASTED", "PAJ_PROCESSING", "COMPLETED", "FAILED", "EXPIRED"],
      default: "INIT",
      index: true,
    },
    failureReason: { type: String },
    expiresAt: { type: Date, required: true, index: true },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

// Prevent concurrent/duplicate active off-ramp orders for the same tip (Paj does not dedupe referenceId)
FiatPayoutOrderSchema.index(
  { tipId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ["INIT", "SHIELDING", "ZEC_BROADCASTED", "PAJ_PROCESSING", "COMPLETED"] },
    },
  }
);

export const FiatPayoutOrder: Model<IFiatPayoutOrder> =
  mongoose.models.FiatPayoutOrder ||
  mongoose.model<IFiatPayoutOrder>("FiatPayoutOrder", FiatPayoutOrderSchema);
