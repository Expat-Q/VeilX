import mongoose, { Schema, Document, Model } from "mongoose";

export interface IUser extends Document {
  xUserId: string;          // Immutable numeric ID from X API v2 (e.g. "14829104829")
  xUsername: string;        // Snapshot display handle (e.g. "bob")
  xDisplayName?: string;
  profileImageUrl?: string;
  bio?: string;
  followersCount?: number;
  followingCount?: number;
  defaultShieldedAddress?: string;
  znsName?: string;         // Canonical bound Zcash Name (e.g. "alice.zcash")
  znsBoundAddress?: string; // Resolved Unified Address at verification time
  znsLastTxid?: string;     // On-chain ZNS txid at verification time (detects transfer/sale)
  znsVerifiedAt?: Date;
  znsVerificationMethod?: "zip321_claim" | "otp_memo" | "wallet_match";
  znsChallengeNonce?: string;
  znsChallengeTarget?: string;
  znsChallengeExpiresAt?: Date;
  encryptedViewingKey?: string;
  viewingKeyType?: "uivk" | "ufvk";
  viewingKeyFingerprint?: string;
  viewingKeyWalletAddress?: string;
  viewingKeyNetwork?: "mainnet" | "testnet";
  viewingKeyDirectPayEnabled?: boolean;
  viewingKeyAddedAt?: Date;
  referredBy?: string;      // Handle or xUserId of referring user
  referralCount: number;    // Total users invited who signed up
  referralRewardsZec: number; // Accrued rewards in ZEC
  referralPoints: number;   // Loyalty reward points
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    xUserId: { type: String, required: true, unique: true, index: true },
    xUsername: { type: String, required: true, index: true },
    xDisplayName: { type: String },
    profileImageUrl: { type: String },
    bio: { type: String },
    followersCount: { type: Number },
    followingCount: { type: Number },
    defaultShieldedAddress: { type: String },
    znsName: { type: String, unique: true, sparse: true, index: true },
    znsBoundAddress: { type: String },
    znsLastTxid: { type: String },
    znsVerifiedAt: { type: Date },
    znsVerificationMethod: { type: String, enum: ["zip321_claim", "otp_memo", "wallet_match"] },
    znsChallengeNonce: { type: String },
    znsChallengeTarget: { type: String },
    znsChallengeExpiresAt: { type: Date },
    encryptedViewingKey: { type: String, select: false },
    viewingKeyType: { type: String, enum: ["uivk", "ufvk"] },
    viewingKeyFingerprint: { type: String },
    viewingKeyWalletAddress: { type: String },
    viewingKeyNetwork: { type: String, enum: ["mainnet", "testnet"] },
    viewingKeyDirectPayEnabled: { type: Boolean, default: false },
    viewingKeyAddedAt: { type: Date },
    referredBy: { type: String, index: true },
    referralCount: { type: Number, default: 0 },
    referralRewardsZec: { type: Number, default: 0 },
    referralPoints: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const User: Model<IUser> =
  mongoose.models.User || mongoose.model<IUser>("User", UserSchema);
