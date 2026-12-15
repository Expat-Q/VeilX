import assert from "assert";
import crypto from "crypto";
import {
  PayoutIntentEngine,
  PayoutRpcAdapter,
  PayoutIntentRecord,
} from "../src/lib/payout-engine";

interface MockChainState {
  height: number;
  txs: Map<string, { confirmations: number; escrowAddress: string; dropped?: boolean }>;
  unspentEscrows: Set<string>;
  broadcastCount: number;
  broadcastsByEntity: Map<string, number>;
  failBroadcastFor?: Set<string>;
  timeoutAfterAcceptFor?: Set<string>;
  rpcDown?: boolean;
  delayMs?: number;
}

function createMockRpc(state: MockChainState): PayoutRpcAdapter {
  return {
    async getBlockHeight() {
      if (state.rpcDown) throw new Error("MOCK_RPC_UNAVAILABLE");
      return state.height;
    },
    async getTxConfirmations(txid: string) {
      if (state.rpcDown) throw new Error("MOCK_RPC_UNAVAILABLE");
      const entry = state.txs.get(txid);
      if (!entry || entry.dropped) return { found: false, confirmations: 0 };
      return { found: true, confirmations: entry.confirmations };
    },
    async isUtxoUnspent(escrowAddress: string) {
      if (state.rpcDown) return "UNKNOWN";
      return state.unspentEscrows.has(escrowAddress) ? "UNSPENT" : "SPENT";
    },
    async broadcastPayout(intent: PayoutIntentRecord) {
      if (state.delayMs) {
        await new Promise((r) => setTimeout(r, state.delayMs));
      }
      if (state.rpcDown) throw new Error("MOCK_RPC_UNAVAILABLE");
      if (state.failBroadcastFor?.has(intent.entityId)) {
        throw new Error("MOCK_BROADCAST_REJECTED");
      }

      const txid = crypto.createHash("sha256").update(`${intent.intentId}:${Date.now()}:${Math.random()}`).digest("hex");
      const expiryHeight = state.height + 40;
      state.broadcastCount++;
      state.broadcastsByEntity.set(
        intent.entityId,
        (state.broadcastsByEntity.get(intent.entityId) || 0) + 1
      );
      state.txs.set(txid, { confirmations: 0, escrowAddress: intent.escrowAddress });
      state.unspentEscrows.delete(intent.escrowAddress);

      if (state.timeoutAfterAcceptFor?.has(intent.entityId)) {
        // Simulates RPC accepting tx to mempool but HTTP response timing out before client receives txid
        throw new Error("MOCK_RPC_TIMEOUT_AFTER_ACCEPT");
      }

      return { txid, expiryHeight };
    },
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runSuite() {
  console.log("==========================================================================");
  console.log("  VeilX — Phase 3 Concurrency, Failure-Injection & Security Test Suite");
  console.log("==========================================================================\n");

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`❌ [FAIL] ${name}: ${err?.message || err}`);
      failed++;
    }
  }

  // Scenario 1: 50 users claiming 50 separate tips concurrently (bounded worker queue)
  let s1Metrics: any = null;
  await test("1. 50 Concurrent Users Claiming 50 Separate Tips (Bounded Queue, maxConcurrency=4)", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
      delayMs: 12,
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });

    const t0 = Date.now();
    const enqueueResults = await Promise.all(
      Array.from({ length: 50 }, (_, i) => {
        const escrow = `t1EscrowUser${i}`;
        chain.unspentEscrows.add(escrow);
        return engine.enqueueIntent({
          entityType: "tip",
          entityId: `tip_50_${i}`,
          claimantXUserId: `user_${i}`,
          destinationAddress: `u1recipient${i}`,
          amountZats: 25_000_000,
          escrowAddress: escrow,
          fundingTxid: `fund_${i}`,
        });
      })
    );
    const enqueueMs = Date.now() - t0;

    assert.strictEqual(enqueueResults.length, 50);
    assert(enqueueResults.every((r) => !r.deduplicated && r.intent.status === "QUEUED"));

    const drainStart = Date.now();
    const drain = await engine.drainQueueBounded(rpc, { maxConcurrency: 4 });
    const drainMs = Date.now() - drainStart;

    assert.strictEqual(drain.processed, 50);
    assert.strictEqual(drain.broadcasted, 50);
    assert.strictEqual(drain.errors, 0);
    assert(drain.peakActiveWorkers <= 4, `Peak active workers ${drain.peakActiveWorkers} exceeded bound 4`);
    assert.strictEqual(chain.broadcastCount, 50);

    // Advance 1 block and reconcile all 50 intents -> CONFIRMED
    chain.height += 1;
    for (const tx of chain.txs.values()) tx.confirmations = 1;
    const all = await engine.getAllIntents();
    for (const item of all) {
      const rec = await engine.reconcileIntent(item.intentId, rpc, 1);
      assert.strictEqual(rec.status, "CONFIRMED");
    }

    const sortedLat = [...drain.latenciesMs].sort((a, b) => a - b);
    const memMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    s1Metrics = {
      enqueueMs,
      drainMs,
      throughputPerSec: Math.round((50 / Math.max(0.001, drainMs / 1000)) * 10) / 10,
      p50Ms: percentile(sortedLat, 50),
      p95Ms: percentile(sortedLat, 95),
      p99Ms: percentile(sortedLat, 99),
      peakActiveWorkers: drain.peakActiveWorkers,
      rssMb: memMb,
    };
    console.log(`   ↳ Metrics: ${JSON.stringify(s1Metrics)}`);
  });

  // Scenario 2: 50 competing requests against 1 tip
  await test("2. 50 Competing Requests Against One Tip (Exactly 1 Intent Created, 0 Duplicates)", async () => {
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        engine.enqueueIntent({
          idempotencyKey: `distinct_req_${i}`,
          entityType: "tip",
          entityId: "tip_hot_single",
          claimantXUserId: "user_victim",
          destinationAddress: "u1dest",
          amountZats: 10_000_000,
          escrowAddress: "t1HotEscrow",
        })
      )
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.strictEqual(fulfilled.length, 1, `Expected 1 fulfilled, got ${fulfilled.length}`);
    assert.strictEqual(rejected.length, 49, `Expected 49 rejected, got ${rejected.length}`);
    assert.strictEqual((await engine.getAllIntents()).length, 1);
  });

  // Scenario 3: Multiple simultaneous claim-all operations (idempotent deduplication)
  await test("3. Simultaneous Claim-All Operations (Zero Duplicate Intents)", async () => {
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const tipIds = ["t_a", "t_b", "t_c", "t_d", "t_e"];
    const batch = () =>
      Promise.all(
        tipIds.map((id) =>
          engine.enqueueIntent({
            entityType: "tip",
            entityId: id,
            claimantXUserId: "creator_1",
            destinationAddress: "u1creator",
            amountZats: 5_000_000,
            escrowAddress: `t1_${id}`,
          })
        )
      );
    const [b1, b2, b3] = await Promise.all([batch(), batch(), batch()]);
    assert.strictEqual(b1.length, 5);
    assert.strictEqual(b2.length, 5);
    assert.strictEqual(b3.length, 5);
    assert.strictEqual((await engine.getAllIntents()).length, 5);
  });

  // Scenario 4: Server restart during transaction construction (lease expires, UTXO still unspent -> safe recovery)
  await test("4. Server Restart During Tx Construction (Lease Expiry + Unspent UTXO -> Recoverable)", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(["t1CrashBeforeTx"]),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const { intent } = await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_crash_pre",
      claimantXUserId: "u1",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1CrashBeforeTx",
    });

    // Worker acquires with 1ms lease and "crashes" before broadcast
    const acquired = await engine.acquireNextQueued("dead_worker", 1);
    assert(acquired && acquired.status === "PROCESSING");
    await new Promise((r) => setTimeout(r, 10));

    // Reconciler confirms UTXO is unspent -> FAILED_RECOVERABLE -> requeue -> succeeds cleanly
    const rec = await engine.reconcileIntent(intent.intentId, rpc);
    assert.strictEqual(rec.status, "FAILED_RECOVERABLE");
    const requeued = await engine.requeueRecoverable(intent.intentId);
    assert.strictEqual(requeued.status, "QUEUED");

    const drain = await engine.drainQueueBounded(rpc, { maxConcurrency: 1 });
    assert.strictEqual(drain.broadcasted, 1);
    assert.strictEqual(chain.broadcastCount, 1);
  });

  // Scenario 5: Server restart immediately after broadcast (txid persisted, reconciles to CONFIRMED)
  await test("5. Server Restart Immediately After Broadcast (Durably Reconciles to CONFIRMED)", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(["t1CrashPostTx"]),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const { intent } = await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_crash_post",
      claimantXUserId: "u2",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1CrashPostTx",
    });
    const acq = await engine.acquireNextQueued("w_post", 60_000);
    const b = await engine.executeProcessingIntent(acq!.intentId, "w_post", rpc);
    assert.strictEqual(b.status, "BROADCASTED");
    assert(b.broadcastTxid);

    // Simulate restart + 1 confirmation
    chain.txs.get(b.broadcastTxid!)!.confirmations = 1;
    const rec = await engine.reconcileIntent(intent.intentId, rpc, 1);
    assert.strictEqual(rec.status, "CONFIRMED");
    assert.strictEqual(chain.broadcastCount, 1);
  });

  // Scenario 6: RPC timeout AFTER transaction acceptance (must NOT unlock & double-broadcast!)
  await test("6. RPC Timeout After Tx Acceptance (Fail-Closed: Refuses Duplicate Broadcast)", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(["t1TimeoutAfterAccept"]),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
      timeoutAfterAcceptFor: new Set(["tip_timeout_accept"]),
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const { intent } = await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_timeout_accept",
      claimantXUserId: "u3",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1TimeoutAfterAccept",
    });

    const acq = await engine.acquireNextQueued("w_timeout", 1);
    let threw = false;
    try {
      await engine.executeProcessingIntent(acq!.intentId, "w_timeout", rpc);
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, true);
    await new Promise((r) => setTimeout(r, 10));

    // Reconciler checks UTXO -> sees SPENT -> MUST NOT transition to FAILED_RECOVERABLE
    const rec = await engine.reconcileIntent(intent.intentId, rpc);
    assert.strictEqual(rec.status, "PROCESSING", "Must stay locked when UTXO is spent after ambiguous timeout");
    assert.strictEqual(chain.broadcastCount, 1);
  });

  // Scenario 7: RPC/DB unavailability during settlement (fail-closed)
  await test("7. RPC Down During Reconciliation (Fail-Closed: Refuses Unsafe Unlock)", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(["t1RpcDown"]),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
      rpcDown: false,
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const { intent } = await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_rpc_down",
      claimantXUserId: "u4",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1RpcDown",
    });
    await engine.acquireNextQueued("w_down", 1);
    await new Promise((r) => setTimeout(r, 10));

    chain.rpcDown = true;
    let rpcErr = false;
    try {
      await engine.reconcileIntent(intent.intentId, rpc);
    } catch {
      rpcErr = true;
    }
    assert.strictEqual(rpcErr, true);
    const cur = await engine.getIntent(intent.intentId);
    assert.strictEqual(cur!.status, "PROCESSING");
  });

  // Scenario 8: Multiple workers attempting the same payout
  await test("8. Multiple Competing Workers Attempting Same Payout (Strict Single Lease)", async () => {
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_multi_worker",
      claimantXUserId: "u5",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1MultiWorker",
    });
    const acquired = await Promise.all(
      Array.from({ length: 10 }, (_, i) => engine.acquireNextQueued(`worker_${i}`, 60_000))
    );
    const winners = acquired.filter(Boolean);
    assert.strictEqual(winners.length, 1, `Expected 1 worker to acquire lease, got ${winners.length}`);
  });

  // Scenario 9 & 10: Unconfirmed tx -> CONFIRMING; Chain Reorg drops tx -> stays CONFIRMING until expiry -> safe recovery
  await test("9 & 10. Unconfirmed Tx -> CONFIRMING & Chain Reorg Recovery After Expiry", async () => {
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(["t1Reorg"]),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
    };
    const rpc = createMockRpc(chain);
    const engine = new PayoutIntentEngine({ useMemory: true, isHaltedOverride: async () => false });
    const { intent } = await engine.enqueueIntent({
      entityType: "tip",
      entityId: "tip_reorg",
      claimantXUserId: "u6",
      destinationAddress: "u1dest",
      amountZats: 10_000_000,
      escrowAddress: "t1Reorg",
    });
    const acq = await engine.acquireNextQueued("w_reorg", 60_000);
    const b = await engine.executeProcessingIntent(acq!.intentId, "w_reorg", rpc);
    assert.strictEqual(b.status, "BROADCASTED");

    // 0 confirmations -> CONFIRMING (NOT CONFIRMED!)
    const r0 = await engine.reconcileIntent(intent.intentId, rpc, 1);
    assert.strictEqual(r0.status, "CONFIRMING");

    // Simulate reorg: tx dropped from chain, UTXO restored to unspent, but STILL before expiryHeight
    chain.txs.get(b.broadcastTxid!)!.dropped = true;
    chain.unspentEscrows.add("t1Reorg");
    const rBeforeExpiry = await engine.reconcileIntent(intent.intentId, rpc, 1);
    assert.strictEqual(rBeforeExpiry.status, "CONFIRMING", "Must NOT recover before expiryHeight");

    // Advance chain past expiryHeight -> safe recovery to FAILED_RECOVERABLE -> requeue -> broadcast succeeds
    chain.height = (b.expiryHeight || 3525040) + 1;
    const rAfterExpiry = await engine.reconcileIntent(intent.intentId, rpc, 1);
    assert.strictEqual(rAfterExpiry.status, "FAILED_RECOVERABLE");
    await engine.requeueRecoverable(intent.intentId);
    const drain = await engine.drainQueueBounded(rpc, { maxConcurrency: 1 });
    assert.strictEqual(drain.broadcasted, 1);
  });

  // Scenario 11: Shared Emergency Payout Halt Mid-Batch
  await test("11. Shared Emergency Payout Halt During Active Processing", async () => {
    let sharedHalted = false;
    const chain: MockChainState = {
      height: 3525000,
      txs: new Map(),
      unspentEscrows: new Set(),
      broadcastCount: 0,
      broadcastsByEntity: new Map(),
      delayMs: 15,
    };
    const rpc: PayoutRpcAdapter = {
      ...createMockRpc(chain),
      async broadcastPayout(intent) {
        const res = await createMockRpc(chain).broadcastPayout(intent);
        if (chain.broadcastCount >= 3) {
          sharedHalted = true; // Trigger shared emergency halt after 3 payouts!
        }
        return res;
      },
    };
    const engine = new PayoutIntentEngine({
      useMemory: true,
      isHaltedOverride: async () => sharedHalted,
    });
    for (let i = 0; i < 15; i++) {
      chain.unspentEscrows.add(`t1Halt_${i}`);
      await engine.enqueueIntent({
        entityType: "tip",
        entityId: `tip_halt_${i}`,
        claimantXUserId: `u_h_${i}`,
        destinationAddress: "u1dest",
        amountZats: 10_000_000,
        escrowAddress: `t1Halt_${i}`,
      });
    }
    const drain = await engine.drainQueueBounded(rpc, { maxConcurrency: 2 });
    assert.strictEqual(drain.halted, true);
    assert(chain.broadcastCount < 15, `Expected halt to stop remaining payouts, broadcasted ${chain.broadcastCount}`);
  });

  // Scenario 12: BIP-39 & Legacy Keyring Recovery Compatibility (SEC-09)
  await test("12. Wallet Keyring BIP-39 Standard Generation & Pre-Migration Legacy Compatibility", async () => {
    const keyringPath = "../extensions/nu7-wallet/src/core/keyring.ts";
    const keyring = await import(keyringPath);
    const m = keyring.generateMnemonic24();
    assert.strictEqual(m.split(" ").length, 24);
    assert.strictEqual(keyring.validateMnemonicPhrase(m), true, "Generated 24-word mnemonic must pass strict BIP-39 checksum");

    // Legacy non-checksum phrase (24 valid English words with invalid BIP-39 checksum)
    const legacyPhrase = Array(24).fill("abandon").join(" ");
    assert.strictEqual(keyring.validateMnemonicPhrase(legacyPhrase), false, "Strict BIP-39 must reject invalid checksum");
    assert.strictEqual(
      keyring.validateMnemonicPhrase(legacyPhrase, { allowLegacyChecksum: true }),
      true,
      "Legacy import flag must allow recovering pre-migration phrase"
    );

    // Deterministic seed & address derivation consistency
    const s1 = keyring.mnemonicToSeed(legacyPhrase);
    const s2 = keyring.mnemonicToSeed(legacyPhrase);
    assert.strictEqual(Buffer.from(s1).toString("hex"), Buffer.from(s2).toString("hex"));
    const acc1 = keyring.deriveZcashAccount(s1, 0, "testnet");
    const acc2 = keyring.deriveZcashAccount(s2, 0, "testnet");
    assert.strictEqual(acc1.address, acc2.address);
    assert.strictEqual(acc1.unifiedAddress, acc2.unifiedAddress);
    assert(acc1.address.startsWith("tm"), "Testnet derivation must start with tm");
    assert(acc1.unifiedAddress.startsWith("utest1"), "Testnet UA must start with utest1");
  });

  console.log("\n--------------------------------------------------------------------------");
  console.log(`Concurrency & Security v2 Suite: ${passed} / ${passed + failed} passed (${Math.round((passed / (passed + failed)) * 100)}%)`);
  console.log("--------------------------------------------------------------------------\n");
  if (failed > 0) process.exit(1);
}

runSuite().catch((err) => {
  console.error("Fatal suite error:", err);
  process.exit(1);
});
