import mongoose, { Schema, Document, Model } from "mongoose";

export interface IXProfileCache extends Document {
  xUserId: string;
  xUsername: string;
  xUsernameLower: string;
  xDisplayName: string;
  bio?: string;
  profileImageUrl?: string;
  isVerified: boolean;
  followersCount?: number;
  followingCount?: number;
  updatedAt: Date;
  createdAt: Date;
}

const XProfileCacheSchema = new Schema<IXProfileCache>(
  {
    xUserId: { type: String, required: true, unique: true, index: true },
    xUsername: { type: String, required: true },
    xUsernameLower: { type: String, required: true, unique: true, index: true },
    xDisplayName: { type: String, required: true, index: true },
    bio: { type: String },
    profileImageUrl: { type: String },
    isVerified: { type: Boolean, default: false },
    followersCount: { type: Number },
    followingCount: { type: Number },
  },
  { timestamps: true }
);

export const XProfileCache: Model<IXProfileCache> =
  mongoose.models.XProfileCache ||
  mongoose.model<IXProfileCache>("XProfileCache", XProfileCacheSchema);
