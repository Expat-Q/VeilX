import mongoose, { Schema, Document, Model } from "mongoose";

export type PayoutIntentStatus =
  | "QUEUED"
  | "PROCESSING"
  | "BROADCASTED"
  | "CONFIRMING"
  | "CONFIRMED"
  | "FAILED_RECOVERABLE"
  | "DEAD_LETTER";

export type PayoutEntityType = "tip" | "paylink" | "request";

export interface IPayoutIntent extends Document {
  intentId: string;
  idempotencyKey: string;
  entityType: PayoutEntityType;
  entityId: string;
  claimantXUserId: string;
  destinationAddress: string;
  amountZats: number;
  escrowAddress: string;
  fundingTxid?: string;
  status: PayoutIntentStatus;
  workerId?: string;
  leaseExpiresAt?: Date;
  broadcastTxid?: string;
  expiryHeight?: number;
  confirmations: number;
  attemptCount: number;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const PayoutIntentSchema = new Schema<IPayoutIntent>(
  {
    intentId: { type: String, required: true, unique: true, index: true },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    entityType: {
      type: String,
      enum: ["tip", "paylink", "request"],
      required: true,
    },
    entityId: { type: String, required: true },
    claimantXUserId: { type: String, required: true, index: true },
    destinationAddress: { type: String, required: true },
    amountZats: { type: Number, required: true },
    escrowAddress: { type: String, required: true },
    fundingTxid: { type: String },
    status: {
      type: String,
      enum: [
        "QUEUED",
        "PROCESSING",
        "BROADCASTED",
        "CONFIRMING",
        "CONFIRMED",
        "FAILED_RECOVERABLE",
        "DEAD_LETTER",
      ],
      default: "QUEUED",
      index: true,
    },
    workerId: { type: String },
    leaseExpiresAt: { type: Date, index: true },
    broadcastTxid: { type: String, index: true },
    expiryHeight: { type: Number },
    confirmations: { type: Number, default: 0 },
    attemptCount: { type: Number, default: 0 },
    lastError: { type: String },
  },
  { timestamps: true }
);

// Authoritative DB-level invariant (SEC-01 / SEC-07):
// At most ONE active or confirmed payout intent may ever exist per financial obligation.
PayoutIntentSchema.index(
  { entityType: 1, entityId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: {
        $in: ["QUEUED", "PROCESSING", "BROADCASTED", "CONFIRMING", "CONFIRMED"],
      },
    },
  }
);

PayoutIntentSchema.index({ status: 1, createdAt: 1 });

export const PayoutIntent: Model<IPayoutIntent> =
  mongoose.models.PayoutIntent ||
  mongoose.model<IPayoutIntent>("PayoutIntent", PayoutIntentSchema);
