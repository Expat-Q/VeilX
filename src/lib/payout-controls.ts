/**
 * Emergency Payout Circuit Breaker & Operations Control
 * Provides an operator-controlled mechanism to halt new outgoing payouts
 * across all instances and workers while keeping non-financial UI,
 * incoming deposits, and diagnostic tools operational.
 */

import { connectToDatabase } from "@/lib/mongodb";

declare global {
  // eslint-disable-next-line no-var
  var __EMERGENCY_PAYOUTS_DISABLED: boolean | undefined;
  // eslint-disable-next-line no-var
  var __EMERGENCY_PAYOUTS_LAST_SYNC: number | undefined;
}

const CONTROL_DOC_ID = "emergency_payout_halt";
const SYNC_TTL_MS = 5000;

export function isPayoutsHalted(): boolean {
  // 1. Process environment variable flag
  if (process.env.DISABLE_PAYOUTS === "true") {
    return true;
  }
  // 2. Dynamic runtime / synced shared circuit breaker
  if (globalThis.__EMERGENCY_PAYOUTS_DISABLED === true) {
    return true;
  }
  return false;
}

/**
 * Shared MongoDB-backed emergency halt check (SEC-10).
 * Synchronizes halt state across restarts and multiple Render instances with a 5s cache.
 */
export async function isPayoutsHaltedDistributed(): Promise<boolean> {
  if (process.env.DISABLE_PAYOUTS === "true") return true;
  const now = Date.now();
  if (
    globalThis.__EMERGENCY_PAYOUTS_LAST_SYNC &&
    now - globalThis.__EMERGENCY_PAYOUTS_LAST_SYNC < SYNC_TTL_MS
  ) {
    return globalThis.__EMERGENCY_PAYOUTS_DISABLED === true;
  }
  try {
    const conn = await connectToDatabase();
    const db = conn.connection.db;
    if (db) {
      const doc = await db.collection("system_controls").findOne({ _id: CONTROL_DOC_ID as any });
      const halted = Boolean(doc?.halted === true);
      globalThis.__EMERGENCY_PAYOUTS_DISABLED = halted;
      globalThis.__EMERGENCY_PAYOUTS_LAST_SYNC = now;
      return halted;
    }
  } catch {
    // Fail closed in production when shared emergency halt state cannot be verified (SEC-03)
    if (process.env.NODE_ENV === "production") {
      console.error("[SECURITY_AUDIT] Failed to verify shared emergency halt state in MongoDB; failing closed.");
      return true;
    }
  }
  return isPayoutsHalted();
}

export function setPayoutsHalted(halted: boolean, operator = "system"): void {
  globalThis.__EMERGENCY_PAYOUTS_DISABLED = halted;
  globalThis.__EMERGENCY_PAYOUTS_LAST_SYNC = Date.now();
  connectToDatabase()
    .then((conn) => {
      const db = conn.connection.db;
      if (!db) return;
      return db.collection("system_controls").updateOne(
        { _id: CONTROL_DOC_ID as any },
        { $set: { halted, operator, updatedAt: new Date() } },
        { upsert: true }
      );
    })
    .catch(() => {});
  console.warn(
    `[SECURITY_AUDIT] Emergency payout circuit breaker state changed to: ${
      halted ? "HALTED" : "ACTIVE"
    } by operator: ${operator} at ${new Date().toISOString()}`
  );
}

export async function setPayoutsHaltedDistributed(halted: boolean, operator = "system"): Promise<void> {
  globalThis.__EMERGENCY_PAYOUTS_DISABLED = halted;
  globalThis.__EMERGENCY_PAYOUTS_LAST_SYNC = Date.now();
  const conn = await connectToDatabase();
  const db = conn.connection.db;
  if (db) {
    await db.collection("system_controls").updateOne(
      { _id: CONTROL_DOC_ID as any },
      { $set: { halted, operator, updatedAt: new Date() } },
      { upsert: true }
    );
  }
}

export function checkPayoutCircuitBreaker(): void {
  if (isPayoutsHalted()) {
    console.warn(
      `[SECURITY_AUDIT] Outgoing payout blocked by emergency circuit breaker at ${new Date().toISOString()}`
    );
    throw new Error(
      "PAYOUTS_HALTED: Emergency payout circuit breaker is ACTIVE. Outgoing payouts are temporarily suspended for security."
    );
  }
}
