import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";

interface RateLimitRecord {
  timestamps: number[];
}

const rateLimitStore = new Map<string, RateLimitRecord>();

// Cleanup stale keys every 5 minutes to prevent memory leaks
if (typeof setInterval !== "undefined") {
  setInterval(() => {
    const now = Date.now();
    for (const [key, record] of rateLimitStore.entries()) {
      record.timestamps = record.timestamps.filter((ts) => now - ts < 600000);
      if (record.timestamps.length === 0) {
        rateLimitStore.delete(key);
      }
    }
  }, 300000);
}

export interface RateLimitOptions {
  limit?: number;      // Max allowed requests in window (default: 30)
  windowMs?: number;   // Window in milliseconds (default: 60,000 = 1 minute)
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

export function rateLimit(key: string, options: RateLimitOptions = {}): RateLimitResult {
  const limit = options.limit || 30;
  const windowMs = options.windowMs || 60000;
  const now = Date.now();
  const windowStart = now - windowMs;

  let record = rateLimitStore.get(key);
  if (!record) {
    if (rateLimitStore.size >= 10000) {
      const oldestKey = rateLimitStore.keys().next().value;
      if (oldestKey) rateLimitStore.delete(oldestKey);
    }
    record = { timestamps: [] };
    rateLimitStore.set(key, record);
  }

  // Filter out timestamps outside the sliding window
  record.timestamps = record.timestamps.filter((ts) => ts > windowStart);

  if (record.timestamps.length >= limit) {
    const oldest = record.timestamps[0];
    const resetSeconds = Math.ceil((oldest + windowMs - now) / 1000);
    return {
      success: false,
      limit,
      remaining: 0,
      resetSeconds: Math.max(1, resetSeconds),
    };
  }

  record.timestamps.push(now);
  return {
    success: true,
    limit,
    remaining: limit - record.timestamps.length,
    resetSeconds: Math.ceil(windowMs / 1000),
  };
}

let rateLimitIndexEnsured = false;

/**
 * Distributed MongoDB-backed fixed-window rate limiter (SEC-10).
 * Persists across Render restarts and multiple instances; falls back cleanly to in-memory Map
 * only when MongoDB is unavailable (e.g. offline unit tests).
 */
export async function rateLimitDistributed(
  key: string,
  options: RateLimitOptions = {}
): Promise<RateLimitResult> {
  const limit = options.limit || 30;
  const windowMs = options.windowMs || 60000;
  const now = Date.now();
  const bucket = Math.floor(now / windowMs);
  const docId = `${key}:${bucket}`;
  const expiresAt = new Date((bucket + 1) * windowMs + 5000);
  const resetSeconds = Math.max(1, Math.ceil(((bucket + 1) * windowMs - now) / 1000));

  try {
    const conn = await connectToDatabase();
    const db = conn.connection.db;
    if (!db) return rateLimit(key, options);
    const col = db.collection("rate_limits");

    if (!rateLimitIndexEnsured) {
      rateLimitIndexEnsured = true;
      col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
    }

    const updated = await col.findOneAndUpdate(
      { _id: docId as any },
      {
        $inc: { count: 1 },
        $setOnInsert: { key, expiresAt, createdAt: new Date(now) },
      },
      { upsert: true, returnDocument: "after" }
    );

    const count = Number(updated?.count || 1);
    if (count > limit) {
      return {
        success: false,
        limit,
        remaining: 0,
        resetSeconds,
      };
    }

    return {
      success: true,
      limit,
      remaining: Math.max(0, limit - count),
      resetSeconds,
    };
  } catch {
    return rateLimit(key, options);
  }
}

export function getClientIp(req: NextRequest): string {
  // Prefer rightmost proxy-appended IP in X-Forwarded-For to prevent client header spoofing (SEC-10)
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      return hops[hops.length - 1];
    }
  }
  const realIp = req.headers.get("x-real-ip");
  if (realIp) {
    return realIp.trim();
  }
  return "127.0.0.1";
}
