import crypto from "crypto";
import { connectToDatabase } from "@/lib/mongodb";
import {
  PayoutIntent,
  PayoutEntityType,
  PayoutIntentStatus,
} from "@/models/PayoutIntent";
import { isPayoutsHaltedDistributed } from "@/lib/payout-controls";

export interface PayoutIntentRecord {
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

export interface PayoutRpcAdapter {
  getBlockHeight(): Promise<number>;
  getTxConfirmations(txid: string): Promise<{ found: boolean; confirmations: number }>;
  isUtxoUnspent(escrowAddress: string, fundingTxid?: string, minZats?: number): Promise<"UNSPENT" | "SPENT" | "UNKNOWN">;
  broadcastPayout(intent: PayoutIntentRecord): Promise<{ txid: string; expiryHeight: number }>;
}

const ACTIVE_OR_FINAL_STATUSES: PayoutIntentStatus[] = [
  "QUEUED",
  "PROCESSING",
  "BROADCASTED",
  "CONFIRMING",
  "CONFIRMED",
];

/**
 * Unified, Durable Payout Intent Engine & Bounded Concurrent-Claim Queue
 * Solves SEC-01 (unsafe timeout lock recovery), SEC-06 (broadcast finality),
 * SEC-07 (unified payout state machine), and SEC-08 (durable bounded claim queue).
 */
export class PayoutIntentEngine {
  private memoryIntents = new Map<string, PayoutIntentRecord>();
  private useMemory: boolean;
  private isHaltedOverride?: () => Promise<boolean>;

  constructor(options?: { useMemory?: boolean; isHaltedOverride?: () => Promise<boolean> }) {
    this.useMemory = Boolean(options?.useMemory);
    this.isHaltedOverride = options?.isHaltedOverride;
  }

  private async checkHaltFailClosed(): Promise<void> {
    const halted = this.isHaltedOverride
      ? await this.isHaltedOverride()
      : await isPayoutsHaltedDistributed();
    if (halted) {
      throw new Error(
        "PAYOUTS_HALTED: Shared emergency payout circuit breaker is active."
      );
    }
  }

  /**
   * Atomically enqueue a durable payout intent.
   * - Idempotent on `idempotencyKey`.
   * - Guarantees at most ONE active or confirmed intent per (entityType, entityId).
   */
  async enqueueIntent(params: {
    idempotencyKey?: string;
    entityType: PayoutEntityType;
    entityId: string;
    claimantXUserId: string;
    destinationAddress: string;
    amountZats: number;
    escrowAddress: string;
    fundingTxid?: string;
  }): Promise<{ intent: PayoutIntentRecord; deduplicated: boolean }> {
    await this.checkHaltFailClosed();

    const idempotencyKey =
      params.idempotencyKey ||
      `${params.entityType}:${params.entityId}:${params.claimantXUserId}`;
    const now = new Date();

    if (this.useMemory) {
      // Idempotency check
      for (const existing of this.memoryIntents.values()) {
        if (existing.idempotencyKey === idempotencyKey) {
          return { intent: existing, deduplicated: true };
        }
        if (
          existing.entityType === params.entityType &&
          existing.entityId === params.entityId &&
          ACTIVE_OR_FINAL_STATUSES.includes(existing.status)
        ) {
          throw new Error(
            `PAYOUT_INTENT_EXISTS: An active or confirmed payout intent (${existing.intentId}, status=${existing.status}) already exists for ${params.entityType}:${params.entityId}.`
          );
        }
      }

      const record: PayoutIntentRecord = {
        intentId: `pi_${crypto.randomBytes(12).toString("hex")}`,
        idempotencyKey,
        entityType: params.entityType,
        entityId: params.entityId,
        claimantXUserId: params.claimantXUserId,
        destinationAddress: params.destinationAddress,
        amountZats: params.amountZats,
        escrowAddress: params.escrowAddress,
        fundingTxid: params.fundingTxid,
        status: "QUEUED",
        confirmations: 0,
        attemptCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.memoryIntents.set(record.intentId, record);
      return { intent: record, deduplicated: false };
    }

    await connectToDatabase();
    const byKey = await PayoutIntent.findOne({ idempotencyKey }).lean();
    if (byKey) {
      return { intent: byKey as unknown as PayoutIntentRecord, deduplicated: true };
    }

    try {
      const created = await PayoutIntent.create({
        intentId: `pi_${crypto.randomBytes(12).toString("hex")}`,
        idempotencyKey,
        entityType: params.entityType,
        entityId: params.entityId,
        claimantXUserId: params.claimantXUserId,
        destinationAddress: params.destinationAddress,
        amountZats: params.amountZats,
        escrowAddress: params.escrowAddress,
        fundingTxid: params.fundingTxid,
        status: "QUEUED",
        confirmations: 0,
        attemptCount: 0,
      });
      return { intent: created.toObject() as PayoutIntentRecord, deduplicated: false };
    } catch (err: any) {
      if (err?.code === 11000) {
        const retryByKey = await PayoutIntent.findOne({ idempotencyKey }).lean();
        if (retryByKey) {
          return { intent: retryByKey as unknown as PayoutIntentRecord, deduplicated: true };
        }
        throw new Error(
          `PAYOUT_INTENT_EXISTS: Duplicate payout intent rejected by unique index for ${params.entityType}:${params.entityId}.`
        );
      }
      throw err;
    }
  }

  /**
   * Atomically claim the next QUEUED intent for a worker with a bounded lease.
   */
  async acquireNextQueued(
    workerId: string,
    leaseMs = 60_000
  ): Promise<PayoutIntentRecord | null> {
    await this.checkHaltFailClosed();
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    if (this.useMemory) {
      const queued = Array.from(this.memoryIntents.values())
        .filter((i) => i.status === "QUEUED")
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      if (queued.length === 0) return null;
      const target = queued[0];
      target.status = "PROCESSING";
      target.workerId = workerId;
      target.leaseExpiresAt = leaseExpiresAt;
      target.attemptCount += 1;
      target.updatedAt = now;
      return { ...target };
    }

    await connectToDatabase();
    const doc = await PayoutIntent.findOneAndUpdate(
      { status: "QUEUED" },
      {
        $set: {
          status: "PROCESSING",
          workerId,
          leaseExpiresAt,
          updatedAt: now,
        },
        $inc: { attemptCount: 1 },
      },
      { sort: { createdAt: 1 }, new: true }
    ).lean();

    return doc ? (doc as unknown as PayoutIntentRecord) : null;
  }

  /**
   * Process a single acquired PROCESSING intent:
   * - Re-checks shared emergency halt right before broadcast.
   * - Transitions PROCESSING -> BROADCASTED (never directly to CONFIRMED!).
   * - If broadcast response is lost / RPC times out, leaves intent in PROCESSING (uncertain)
   *   so reconciliation must prove expiry + UTXO unspent before any retry.
   */
  async executeProcessingIntent(
    intentId: string,
    workerId: string,
    rpc: PayoutRpcAdapter
  ): Promise<PayoutIntentRecord> {
    await this.checkHaltFailClosed();
    const intent = await this.getIntent(intentId);
    if (!intent) {
      throw new Error(`INTENT_NOT_FOUND: ${intentId}`);
    }
    if (intent.status !== "PROCESSING" || intent.workerId !== workerId) {
      throw new Error(
        `INTENT_LEASE_MISMATCH: Intent ${intentId} is not owned by worker ${workerId} (status=${intent.status}).`
      );
    }

    try {
      const { txid, expiryHeight } = await rpc.broadcastPayout(intent);
      return await this.markBroadcasted(intentId, workerId, txid, expiryHeight);
    } catch (err: any) {
      // Do NOT auto-reset to QUEUED on broadcast error/timeout: outcome may be uncertain!
      const msg = err?.message || "Broadcast error";
      await this.recordError(intentId, msg);
      throw err;
    }
  }

  async markBroadcasted(
    intentId: string,
    workerId: string,
    txid: string,
    expiryHeight: number
  ): Promise<PayoutIntentRecord> {
    const now = new Date();
    if (this.useMemory) {
      const target = this.memoryIntents.get(intentId);
      if (!target || target.status !== "PROCESSING" || target.workerId !== workerId) {
        throw new Error(`INTENT_LEASE_MISMATCH: Cannot mark ${intentId} broadcasted.`);
      }
      target.status = "BROADCASTED";
      target.broadcastTxid = txid;
      target.expiryHeight = expiryHeight;
      target.updatedAt = now;
      return { ...target };
    }

    await connectToDatabase();
    const updated = await PayoutIntent.findOneAndUpdate(
      { intentId, status: "PROCESSING", workerId },
      {
        $set: {
          status: "BROADCASTED",
          broadcastTxid: txid,
          expiryHeight,
          updatedAt: now,
        },
      },
      { new: true }
    ).lean();
    if (!updated) {
      throw new Error(`INTENT_LEASE_MISMATCH: Cannot mark ${intentId} broadcasted.`);
    }
    return updated as unknown as PayoutIntentRecord;
  }

  private async recordError(intentId: string, errorMsg: string): Promise<void> {
    const now = new Date();
    if (this.useMemory) {
      const target = this.memoryIntents.get(intentId);
      if (target) {
        target.lastError = errorMsg;
        target.updatedAt = now;
      }
      return;
    }
    await connectToDatabase();
    await PayoutIntent.updateOne(
      { intentId },
      { $set: { lastError: errorMsg, updatedAt: now } }
    );
  }

  /**
   * Authoritative On-Chain Reconciliation (SEC-01 & SEC-06):
   * - BROADCASTED / CONFIRMING:
   *     - confirmations >= minConfirmations -> CONFIRMED (final settlement!)
   *     - confirmations === 0 -> CONFIRMING
   *     - tx missing (dropped/reorged) AND currentHeight > expiryHeight AND UTXO positively UNSPENT -> FAILED_RECOVERABLE
   * - PROCESSING (crashed/timed out worker):
   *     - NEVER unlocks purely on timeout!
   *     - Only transitions to FAILED_RECOVERABLE if lease expired AND (no broadcastTxid OR currentHeight > expiryHeight)
   *       AND RPC positively confirms UTXO is UNSPENT.
   */
  async reconcileIntent(
    intentId: string,
    rpc: PayoutRpcAdapter,
    minConfirmations = 1
  ): Promise<PayoutIntentRecord> {
    const intent = await this.getIntent(intentId);
    if (!intent) throw new Error(`INTENT_NOT_FOUND: ${intentId}`);
    if (intent.status === "CONFIRMED" || intent.status === "DEAD_LETTER") {
      return intent;
    }

    const now = new Date();

    if (intent.broadcastTxid) {
      const txStatus = await rpc.getTxConfirmations(intent.broadcastTxid);
      if (txStatus.found && txStatus.confirmations >= minConfirmations) {
        return this.transitionStatus(intentId, {
          status: "CONFIRMED",
          confirmations: txStatus.confirmations,
          updatedAt: now,
        });
      }
      if (txStatus.found && txStatus.confirmations === 0) {
        return this.transitionStatus(intentId, {
          status: "CONFIRMING",
          confirmations: 0,
          updatedAt: now,
        });
      }

      // Tx not found (dropped or reorged): ONLY recover if past expiryHeight AND UTXO is confirmed UNSPENT
      const currentHeight = await rpc.getBlockHeight();
      if (intent.expiryHeight && currentHeight > intent.expiryHeight) {
        const utxoState = await rpc.isUtxoUnspent(
          intent.escrowAddress,
          intent.fundingTxid,
          intent.amountZats
        );
        if (utxoState === "UNSPENT") {
          return this.transitionStatus(intentId, {
            status: "FAILED_RECOVERABLE",
            confirmations: 0,
            lastError: `Broadcast tx ${intent.broadcastTxid} expired at height ${intent.expiryHeight} (current ${currentHeight}) and escrow UTXO verified unspent.`,
            updatedAt: now,
          });
        }
      }

      // Fail closed: remain CONFIRMING until definitively expired + unspent
      return this.transitionStatus(intentId, {
        status: "CONFIRMING",
        confirmations: 0,
        updatedAt: now,
      });
    }

    // No broadcastTxid recorded (worker crashed or RPC timed out during broadcast)
    if (intent.status === "PROCESSING") {
      const leaseExpired =
        intent.leaseExpiresAt && now.getTime() > new Date(intent.leaseExpiresAt).getTime();
      if (!leaseExpired) {
        return intent;
      }

      const currentHeight = await rpc.getBlockHeight();
      const pastExpiry = !intent.expiryHeight || currentHeight > intent.expiryHeight;
      if (!pastExpiry) {
        return intent;
      }

      const utxoState = await rpc.isUtxoUnspent(
        intent.escrowAddress,
        intent.fundingTxid,
        intent.amountZats
      );
      if (utxoState === "UNSPENT") {
        return this.transitionStatus(intentId, {
          status: "FAILED_RECOVERABLE",
          lastError: "Worker lease expired before broadcast; escrow UTXO confirmed unspent.",
          updatedAt: now,
        });
      }
      // Fail closed when SPENT or UNKNOWN
      return intent;
    }

    return intent;
  }

  /**
   * Re-enqueue a FAILED_RECOVERABLE intent cleanly for retry (up to maxAttempts).
   */
  async requeueRecoverable(intentId: string, maxAttempts = 5): Promise<PayoutIntentRecord> {
    await this.checkHaltFailClosed();
    const intent = await this.getIntent(intentId);
    if (!intent) throw new Error(`INTENT_NOT_FOUND: ${intentId}`);
    if (intent.status !== "FAILED_RECOVERABLE") {
      throw new Error(`INTENT_NOT_RECOVERABLE: status=${intent.status}`);
    }
    const nextStatus: PayoutIntentStatus =
      intent.attemptCount >= maxAttempts ? "DEAD_LETTER" : "QUEUED";

    return this.transitionStatus(intentId, {
      status: nextStatus,
      workerId: undefined,
      leaseExpiresAt: undefined,
      broadcastTxid: undefined,
      updatedAt: new Date(),
    });
  }

  private async transitionStatus(
    intentId: string,
    patch: Partial<PayoutIntentRecord>
  ): Promise<PayoutIntentRecord> {
    if (this.useMemory) {
      const target = this.memoryIntents.get(intentId);
      if (!target) throw new Error(`INTENT_NOT_FOUND: ${intentId}`);
      Object.assign(target, patch);
      return { ...target };
    }
    await connectToDatabase();
    const updated = await PayoutIntent.findOneAndUpdate(
      { intentId },
      { $set: patch },
      { new: true }
    ).lean();
    if (!updated) throw new Error(`INTENT_NOT_FOUND: ${intentId}`);
    return updated as unknown as PayoutIntentRecord;
  }

  async getIntent(intentId: string): Promise<PayoutIntentRecord | null> {
    if (this.useMemory) {
      const found = this.memoryIntents.get(intentId);
      return found ? { ...found } : null;
    }
    await connectToDatabase();
    const doc = await PayoutIntent.findOne({ intentId }).lean();
    return doc ? (doc as unknown as PayoutIntentRecord) : null;
  }

  async getAllIntents(): Promise<PayoutIntentRecord[]> {
    if (this.useMemory) {
      return Array.from(this.memoryIntents.values()).map((i) => ({ ...i }));
    }
    await connectToDatabase();
    const docs = await PayoutIntent.find({}).lean();
    return docs as unknown as PayoutIntentRecord[];
  }

  /**
   * Bounded Concurrent Claim Queue Processor (SEC-08):
   * Runs at most `maxConcurrency` simultaneous workers draining QUEUED intents.
   */
  async drainQueueBounded(
    rpc: PayoutRpcAdapter,
    options?: { maxConcurrency?: number; leaseMs?: number }
  ): Promise<{
    processed: number;
    broadcasted: number;
    errors: number;
    halted: boolean;
    latenciesMs: number[];
    peakActiveWorkers: number;
  }> {
    const maxConcurrency = Math.max(1, options?.maxConcurrency ?? 2);
    const leaseMs = options?.leaseMs ?? 60_000;

    let processed = 0;
    let broadcasted = 0;
    let errors = 0;
    let halted = false;
    let activeWorkers = 0;
    let peakActiveWorkers = 0;
    const latenciesMs: number[] = [];

    const runWorker = async (workerIdx: number) => {
      const workerId = `worker_${workerIdx}_${crypto.randomBytes(3).toString("hex")}`;
      while (true) {
        let intent: PayoutIntentRecord | null = null;
        try {
          intent = await this.acquireNextQueued(workerId, leaseMs);
        } catch (err: any) {
          if (err?.message?.includes("PAYOUTS_HALTED")) {
            halted = true;
            return;
          }
          errors++;
          return;
        }
        if (!intent) return;

        activeWorkers++;
        if (activeWorkers > peakActiveWorkers) peakActiveWorkers = activeWorkers;
        const start = Date.now();
        try {
          await this.executeProcessingIntent(intent.intentId, workerId, rpc);
          broadcasted++;
          processed++;
        } catch (err: any) {
          if (err?.message?.includes("PAYOUTS_HALTED")) {
            halted = true;
          }
          errors++;
          processed++;
        } finally {
          latenciesMs.push(Date.now() - start);
          activeWorkers--;
        }
      }
    };

    const workers = Array.from({ length: maxConcurrency }, (_, idx) => runWorker(idx));
    await Promise.all(workers);

    return {
      processed,
      broadcasted,
      errors,
      halted,
      latenciesMs,
      peakActiveWorkers,
    };
  }
}

export const defaultPayoutEngine = new PayoutIntentEngine();
