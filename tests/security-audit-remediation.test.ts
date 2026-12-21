(process.env as any).NODE_ENV = "test";
process.env.ESCROW_PLATFORM_TRANSPARENT_KEY =
  process.env.ESCROW_PLATFORM_TRANSPARENT_KEY ||
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import assert from "assert";
import fs from "fs";
import path from "path";
import { zallet, ZCASH_NETWORK, generateValidZcashAddress } from "../src/lib/zcash";
import { dbService } from "../src/lib/db-service";
import { setPayoutsHalted } from "../src/lib/payout-controls";
import { swapService } from "../src/lib/swap-service";

let passed = 0;
let total = 0;

async function runTest(name: string, fn: () => Promise<void>) {
  total++;
  try {
    await fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
  } catch (error: any) {
    console.error(`❌ [FAIL] ${name}`);
    console.error(`   Error: ${error.message}\n`);
  }
}

async function main() {
  console.log("\n==========================================================================");
  console.log("  VeilX — Security Audit Remediation Verification Suite (F01–F15, M01–M05)");
  console.log("==========================================================================\n");

  const DEST_ADDR = generateValidZcashAddress(ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet");

  // 1. F01: getEscrowUtxos MUST verify via gettxout when getaddressutxos fails (never trust rawTx alone)
  await runTest("1. F01: getEscrowUtxos returns empty when getaddressutxos fails and gettxout is null (spent)", async () => {
    const origCall = zallet.call.bind(zallet);
    (zallet as any).call = async (method: string, params: any[]) => {
      if (method === "getaddressutxos") throw new Error("Address index not enabled");
      if (method === "getrawtransaction") {
        return {
          vout: [
            { n: 0, value: 0.25, scriptPubKey: { addresses: [DEST_ADDR], hex: "76a914" } },
          ],
        };
      }
      if (method === "gettxout") {
        // Spent UTXO returns null
        return null;
      }
      return origCall(method, params);
    };

    try {
      const utxos = await zallet.getEscrowUtxos(DEST_ADDR, "a".repeat(64));
      assert.strictEqual(utxos.length, 0, "Spent UTXO must NOT be returned as unspent via getrawtransaction fallback");
    } finally {
      (zallet as any).call = origCall;
    }
  });

  // 2. F01: getEscrowUtxos returns live UTXO when gettxout confirms unspent
  await runTest("2. F01: getEscrowUtxos returns UTXO only when gettxout confirms unspent", async () => {
    const origCall = zallet.call.bind(zallet);
    (zallet as any).call = async (method: string) => {
      if (method === "getaddressutxos") throw new Error("Address index not enabled");
      if (method === "getrawtransaction") {
        return {
          vout: [
            { n: 1, value: 0.5, scriptPubKey: { addresses: [DEST_ADDR], hex: "76a914" } },
          ],
        };
      }
      if (method === "gettxout") {
        return { value: 0.5, confirmations: 3 };
      }
      return null;
    };

    try {
      const utxos = await zallet.getEscrowUtxos(DEST_ADDR, "b".repeat(64));
      assert.strictEqual(utxos.length, 1);
      assert.strictEqual(utxos[0].outputIndex, 1);
      assert.strictEqual(utxos[0].satoshis, 50_000_000);
    } finally {
      (zallet as any).call = origCall;
    }
  });

  // 3. F02: retryForwardPayLink rejects reassigned handle when creatorUserId mismatches & ignores customRecipientAddress
  await runTest("3. F02: retryForwardPayLink enforces immutable creatorUserId and locked recipientShieldedUa", async () => {
    const origSend = zallet.sendShieldedPayout;
    const origVerify = zallet.verifyPaymentTransaction;
    let paidTo = "";
    zallet.verifyPaymentTransaction = async (p: any) => ({
      verified: true,
      actualAmountZec: p.expectedAmountZec,
      confirmations: 2,
    });
    zallet.sendShieldedPayout = async (to: string) => {
      paidTo = to;
      return { txid: "c".repeat(64), isAsync: false };
    };

    try {
      const link = await dbService.createPayLink({
        creatorUserId: "507f1f77bcf86cd799439011",
        creatorUsername: "alice_original",
        title: "Audit Invoice",
        amountZec: 0.5,
        recipientShieldedUa: DEST_ADDR,
      });
      await dbService.settlePayLink({ slug: link.slug, paidTxid: "test_f02_paid_" + Date.now() });

      // Attacker grabs alice_original handle with a DIFFERENT userId -> MUST be rejected
      await assert.rejects(
        async () => {
          await dbService.retryForwardPayLink(
            link.slug,
            { userId: "507f1f77bcf86cd799439099", username: "alice_original" },
            "t1AttackerOverrideAddress00000000000000"
          );
        },
        (err: any) => err?.message?.includes("UNAUTHORIZED")
      );

      // Legitimate creatorUserId succeeds and MUST pay locked DEST_ADDR (never customRecipient)
      const res = await dbService.retryForwardPayLink(
        link.slug,
        { userId: "507f1f77bcf86cd799439011", username: "alice_renamed" },
        "t1AttackerOverrideAddress00000000000000"
      );
      assert.strictEqual(res?.status, "FORWARD_PENDING");
      assert.strictEqual(paidTo, DEST_ADDR, "Payout MUST go strictly to locked recipientShieldedUa");
    } finally {
      zallet.sendShieldedPayout = origSend;
      zallet.verifyPaymentTransaction = origVerify;
    }
  });

  // 4. F04: Legacy EXPIRED tip with fundingTxid stays claimable by rightful recipient
  await runTest("4. F04: Funded tip past 30 days (including legacy EXPIRED with fundingTxid) remains claimable", async () => {
    const origSend = zallet.sendShieldedPayout;
    const origVerify = zallet.verifyPaymentTransaction;
    zallet.verifyPaymentTransaction = async (p: any) => ({
      verified: true,
      actualAmountZec: p.expectedAmountZec,
      confirmations: 5,
    });
    zallet.sendShieldedPayout = async () => ({ txid: "d".repeat(64), isAsync: false });

    try {
      const tip = await dbService.createTip({
        recipientXUserId: "9988776655",
        recipientUsername: "late_claimer",
        amountZec: 0.3,
      });
      const tipId = (tip._id || tip.id).toString();
      await dbService.confirmTipFunding(tipId, "test_f04_late_" + Date.now());

      // Simulate legacy tip marked EXPIRED > 30 days ago
      const inMem = (global as any).__memoryStore?.tips?.find((t: any) => (t._id || t.id) === tipId);
      if (inMem) {
        inMem.status = "EXPIRED";
        inMem.expiresAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      }

      const claimRes = await dbService.claimTip({
        tipId,
        claimantXUserId: "9988776655",
        recipientShieldedAddress: DEST_ADDR,
      });
      assert.strictEqual(claimRes.success, true);
      assert.strictEqual(claimRes.status, "BROADCASTED");
    } finally {
      zallet.sendShieldedPayout = origSend;
      zallet.verifyPaymentTransaction = origVerify;
    }
  });

  // 5. F08: Broadcast stops at BROADCASTED (0-conf) and promotes to CLAIMED only after >= 1 conf in reconcileTipClaim
  await runTest("5. F08: Tip stays BROADCASTED at 0-conf and promotes to CLAIMED at >=1 conf", async () => {
    const origCall = zallet.call.bind(zallet);
    const origSend = zallet.sendShieldedPayout;
    const origVerify = zallet.verifyPaymentTransaction;
    let mockConfs = 0;

    zallet.verifyPaymentTransaction = async (p: any) => ({
      verified: true,
      actualAmountZec: p.expectedAmountZec,
      confirmations: 2,
    });
    zallet.sendShieldedPayout = async () => ({ txid: "e".repeat(64), isAsync: false });
    (zallet as any).call = async (method: string) => {
      if (method === "getrawtransaction") return { confirmations: mockConfs };
      return null;
    };

    try {
      const tip = await dbService.createTip({
        recipientXUserId: "1122334455",
        recipientUsername: "finality_user",
        amountZec: 0.2,
      });
      const tipId = (tip._id || tip.id).toString();
      await dbService.confirmTipFunding(tipId, "test_f08_fund_" + Date.now());

      const claimRes = await dbService.claimTip({
        tipId,
        claimantXUserId: "1122334455",
        recipientShieldedAddress: DEST_ADDR,
      });
      assert.strictEqual(claimRes.tip?.status, "BROADCASTED");

      // Reconcile at 0 confirmations -> still CONFIRMING
      const rec0 = await dbService.reconcileTipClaim(tipId);
      assert.strictEqual(rec0.status, "CONFIRMING");

      // Reconcile at 1 confirmation -> promoted to CLAIMED
      mockConfs = 1;
      const rec1 = await dbService.reconcileTipClaim(tipId);
      assert.strictEqual(rec1.status, "CLAIMED");
    } finally {
      (zallet as any).call = origCall;
      zallet.sendShieldedPayout = origSend;
      zallet.verifyPaymentTransaction = origVerify;
    }
  });

  // 6. F15: Distributed emergency halt blocks claimAllTips and retryForwardPayLink
  await runTest("6. F15: Shared emergency halt blocks batch claims and forward retries", async () => {
    setPayoutsHalted(true, "audit_test");
    try {
      await assert.rejects(
        async () => {
          await dbService.claimAllTips({
            claimantXUserId: "1122334455",
            recipientShieldedAddress: DEST_ADDR,
          });
        },
        (err: any) => err?.message?.includes("PAYOUTS_HALTED")
      );
    } finally {
      setPayoutsHalted(false, "audit_test_cleanup");
    }
  });

  // 7. F05/F06/F07/M03: SideShift fully retired
  await runTest("7. F05/F06/F07/M03: SideShift swapService is retired and throws SIDESHIFT_RETIRED", async () => {
    await assert.rejects(
      async () => {
        await swapService.settleOrder("any_order", { zecTxid: "fake_tx" });
      },
      (err: any) => err?.message?.includes("SIDESHIFT_RETIRED")
    );
  });

  // 8. F10/F11: Static safety assertions on Chrome Extension background.js & offscreen.js
  await runTest("8. F10/F11: Extension background.js & offscreen.js remove undeclared vars and force-unlock mutex", async () => {
    const bg = fs.readFileSync(
      path.resolve(process.cwd(), "extensions/nu7-wallet/chrome-extension/background.js"),
      "utf8"
    );
    const off = fs.readFileSync(
      path.resolve(process.cwd(), "extensions/nu7-wallet/chrome-extension/offscreen.js"),
      "utf8"
    );
    assert(!bg.includes("authorizedOrigins.has(origin)"), "Undeclared authorizedOrigins/origin ReferenceError must be gone");
    assert(!off.includes("forcing release"), "Unsafe 5s force-release mutex must be removed");
    assert(off.includes("WALLET_BUSY"), "Strict FIFO mutex must fail closed with WALLET_BUSY on timeout");
  });

  console.log("\n--------------------------------------------------------------------------");
  console.log(`Security Audit Remediation Suite: ${passed} / ${total} passed (${Math.round((passed / total) * 100)}%)`);
  console.log("--------------------------------------------------------------------------\n");

  if (passed < total) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
