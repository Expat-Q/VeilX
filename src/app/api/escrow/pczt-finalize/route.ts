import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import {
  zalletClient,
  validateZcashAddress,
  ZCASH_NETWORK,
  ALLOW_PAYMENT_SIMULATION,
  getNetworkConfig,
  getExplorerUrl,
  addressToP2pkhScriptHex,
  extractRawOrchardAddressHex,
} from "@/lib/zcash";
import { deriveTipEscrowKeypair } from "@/lib/escrow/tip-escrow-keys";
import { checkPayoutCircuitBreakerDistributed } from "@/lib/escrow/circuit-breaker";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { getWasmEngine } from "@/lib/escrow/ufvk-watcher";
import { connectToDatabase } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { OrchardActionBundle, ShieldingPcztParams } from "@/types/pczt";
import { PcztFinalizeRequest, PcztFinalizeResponse } from "@/types/api-contracts";
import crypto from "crypto";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const rl = await rateLimitDistributed(`pczt_finalize_${getClientIp(req)}`, { limit: 30, windowMs: 60000 });
    if (!rl.success) {
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: `RATE_LIMIT_EXCEEDED: Retry in ${rl.resetSeconds}s.` },
        { status: 429 }
      );
    }

    const body: PcztFinalizeRequest & {
      transparentUtxo?: ShieldingPcztParams["transparentUtxo"];
      expiryHeight?: number;
    } = await req.json().catch(() => ({}));

    const { tipId, paylinkSlug, requestId, destinationAddress: rawDest, proofBundle } = body;

    if (!tipId && !paylinkSlug && !requestId) {
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Missing required identifier (tipId, paylinkSlug, or requestId)" },
        { status: 400 }
      );
    }

    if (!proofBundle) {
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Missing client proofBundle (OrchardActionBundle)" },
        { status: 400 }
      );
    }

    const wasm = await getWasmEngine();
    const mongooseConn = await connectToDatabase();
    const db = mongooseConn.connection.db!;

    const user = await getCurrentUser().catch(() => null);
    if (tipId && (!user || !user.xUserId)) {
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Authentication required to claim tips" },
        { status: 401 }
      );
    }

    // Hard 90-minute expiry guard for Paj Cash pooled deposit addresses (prevents sending ZEC to a reclaimed address)
    if (tipId && rawDest && typeof rawDest === "string") {
      const pajOrder = await db.collection("fiatpayoutorders").findOne({
        tipId: String(tipId),
        pajDepositUa: rawDest.trim(),
      });
      if (pajOrder && pajOrder.expiresAt && new Date(pajOrder.expiresAt).getTime() <= Date.now()) {
        await db.collection("fiatpayoutorders").updateOne(
          { _id: pajOrder._id, status: "INIT" },
          { $set: { status: "EXPIRED" } }
        );
        return NextResponse.json<PcztFinalizeResponse>(
          {
            success: false,
            error: "PAJ_ORDER_EXPIRED: Bank cashout window expired. Please start a fresh bank withdrawal.",
          },
          { status: 409 }
        );
      }
    }

    // 1. Acquire Atomic Database Precondition Lock (prevent duplicate payouts / race conditions)
    let itemDoc: any = null;
    let itemType: "tip" | "paylink" | "request" = "tip";
    let entityId = "";

    if (tipId) {
      if (!ObjectId.isValid(tipId)) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Invalid tipId format." },
          { status: 400 }
        );
      }
      itemType = "tip";
      entityId = tipId;
      const existingTip = await db.collection("tips").findOne({ _id: new ObjectId(tipId) });
      if (!existingTip) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Tip not found." },
          { status: 404 }
        );
      }
      const hasNumericRecipientId = typeof existingTip.recipientXUserId === "string" && /^\d+$/.test(existingTip.recipientXUserId);
      const isRecipient = hasNumericRecipientId
        ? existingTip.recipientXUserId === user!.xUserId
        : (existingTip.recipientXUserId && existingTip.recipientXUserId === user!.xUserId) ||
          (existingTip.recipientUsernameSnapshot &&
            existingTip.recipientUsernameSnapshot.toLowerCase() === user!.xUsername?.toLowerCase());
      if (!isRecipient) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Unauthorized: You do not own this tip." },
          { status: 403 }
        );
      }

      const lockNow = new Date();
      itemDoc = await db.collection("tips").findOneAndUpdate(
        {
          _id: new ObjectId(tipId),
          status: "FUNDED",
        },
        {
          $set: {
            status: "CLAIMING",
            claimLockId: `pczt_${crypto.randomUUID()}`,
            claimAttemptAt: lockNow,
            payoutSubmittedAt: lockNow,
            updatedAt: lockNow,
          },
        },
        { returnDocument: "after" }
      );

      if (!itemDoc) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Tip is not in FUNDED state or is already being claimed." },
          { status: 409 }
        );
      }
    } else if (paylinkSlug) {
      itemType = "paylink";
      entityId = paylinkSlug;
      const existing = await db.collection("paymentlinks").findOne({ slug: paylinkSlug });
      if (!existing) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "PayLink not found." },
          { status: 404 }
        );
      }
      if (existing.forwardTxid) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "PayLink has already been forwarded or cannot be settled." },
          { status: 409 }
        );
      }
      if (!existing.paidTxid && !existing.fundingTxid) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "PayLink has not received a confirmed transaction yet." },
          { status: 400 }
        );
      }
      if (!["SETTLING", "PAID"].includes(existing.status)) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: `PayLink is in status '${existing.status}' and cannot be settled.` },
          { status: 400 }
        );
      }

      itemDoc = await db.collection("paymentlinks").findOneAndUpdate(
        {
          slug: paylinkSlug,
          status: existing.status,
          forwardTxid: { $exists: false },
        },
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardAttemptAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );

      if (!itemDoc) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "PayLink has already been forwarded or cannot be settled." },
          { status: 409 }
        );
      }
    } else if (requestId) {
      if (!ObjectId.isValid(requestId)) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Invalid requestId format." },
          { status: 400 }
        );
      }
      itemType = "request";
      entityId = requestId;
      const existing = await db.collection("paymentrequests").findOne({ _id: new ObjectId(requestId) });
      if (!existing) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Payment request not found." },
          { status: 404 }
        );
      }
      if (existing.forwardTxid) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Payment request has already been forwarded or cannot be settled." },
          { status: 409 }
        );
      }
      if (!existing.paidTxid && !existing.fundingTxid) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Payment request has not received a confirmed transaction yet." },
          { status: 400 }
        );
      }
      if (!["SETTLING", "FULFILLED", "PAID"].includes(existing.status)) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: `Payment request is in status '${existing.status}' and cannot be settled.` },
          { status: 400 }
        );
      }

      itemDoc = await db.collection("paymentrequests").findOneAndUpdate(
        {
          _id: new ObjectId(requestId),
          status: existing.status,
          forwardTxid: { $exists: false },
        },
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardAttemptAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );

      if (!itemDoc) {
        return NextResponse.json<PcztFinalizeResponse>(
          { success: false, error: "Payment request has already been forwarded or cannot be settled." },
          { status: 409 }
        );
      }
    }

    // 2. Anti-Tamper Verification: Destination Address & Payout Amount
    let destAddress = rawDest?.trim();
    if (!destAddress) {
      if (itemType === "tip") {
        destAddress = itemDoc.recipientShieldedAddress;
      } else {
        destAddress = itemDoc.recipientShieldedUa;
      }
    }

    if (!destAddress) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Destination address could not be resolved." },
        { status: 400 }
      );
    }

    if (destAddress.startsWith("zs1") || destAddress.startsWith("ztestsapling1")) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        {
          success: false,
          error:
            "ZIP-219: New deposits to legacy Sapling (zs1/ztestsapling1) addresses are disabled for NU8. Please use a Unified Address (u1/zu1 or utest1/zutest1).",
        },
        { status: 400 }
      );
    }

    if (!validateZcashAddress(destAddress, ZCASH_NETWORK)) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: `Invalid destination Zcash address for network '${ZCASH_NETWORK}'` },
        { status: 400 }
      );
    }

    if ((itemType === "paylink" || itemType === "request") && destAddress !== itemDoc.recipientShieldedUa) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Destination address must match the stored payout address." },
        { status: 403 }
      );
    }

    // Expected net payout in zatoshis (item amount minus 10,000 ZIP-317 fee)
    const expectedPayoutZats = Math.round(itemDoc.amountZec * 1e8) - 10000;
    const netPayoutZec = expectedPayoutZats / 1e8;

    // Verify proof bundle bundle integrity
    if (!proofBundle.actions || !Array.isArray(proofBundle.actions) || proofBundle.actions.length < 2) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Anti-tamper violation: Proof bundle must contain at least 2 Orchard actions." },
        { status: 400 }
      );
    }

    // In Orchard V5 shielding, valueBalanceZats must equal -payoutValueZats (negative outflow into shielded pool)
    const submittedBalanceZats = Math.abs(Number(proofBundle.valueBalanceZats));
    if (submittedBalanceZats !== expectedPayoutZats) {
      console.warn(
        `[SECURITY_AUDIT] Anti-tamper violation: Submitted value balance (${submittedBalanceZats}) does not match expected (${expectedPayoutZats})`
      );
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Anti-tamper violation: Payout value mismatch." },
        { status: 400 }
      );
    }

    // 3. SEC-03: Distributed fail-closed Circuit Breaker Check before transaction broadcast
    try {
      await checkPayoutCircuitBreakerDistributed(netPayoutZec);
    } catch (cbErr: any) {
      console.warn(`[SECURITY_AUDIT] Circuit breaker tripped for ${itemType} ${entityId}:`, cbErr.message);
      await suspendItemState(db, itemType, entityId, cbErr.message);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: cbErr.message || "Settlement suspended by circuit breaker." },
        { status: 503 }
      );
    }

    // 4. Derive Deterministic Escrow Keypair for this entity (SEC-02)
    const activeNet = ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";
    const escrowKey = deriveTipEscrowKeypair(entityId, activeNet);
    const escrowAddress = itemDoc.transparentDepositAddress || itemDoc.escrowDepositAddress || escrowKey.address;
    const escrowPrivateKey = escrowKey.privateKeyHex;

    // 5. Locate Transparent Escrow UTXO strictly from server-side verified fundingTxid/paidTxid
    let utxo: any = null;
    {
      const fundingTxid = itemDoc.fundingTxid || itemDoc.paidTxid;
      if (fundingTxid) {
        try {
          const rawTx = await zalletClient.call<any>("getrawtransaction", [fundingTxid.trim(), 1]);
          if (rawTx && Array.isArray(rawTx.vout)) {
            for (let i = 0; i < rawTx.vout.length; i++) {
              const out = rawTx.vout[i];
              const addresses: string[] = out.scriptPubKey?.addresses || (out.scriptPubKey?.address ? [out.scriptPubKey.address] : []);
              if (addresses.includes(escrowAddress)) {
                utxo = {
                  txid: fundingTxid.trim(),
                  vout: typeof out.n === "number" ? out.n : i,
                  amountZats: Math.round((out.value || 0) * 1e8),
                  scriptPubKeyHex: out.scriptPubKey.hex,
                  escrowAddress,
                };
                break;
              }
            }
          }
        } catch {
          // handled below
        }
      }

      if (!utxo && ALLOW_PAYMENT_SIMULATION) {
        utxo = {
          txid: fundingTxid || `sim_tx_${crypto.randomBytes(28).toString("hex")}`,
          vout: 0,
          amountZats: Math.round(itemDoc.amountZec * 1e8),
          scriptPubKeyHex: addressToP2pkhScriptHex(escrowAddress),
          escrowAddress,
        };
      }
    }

    if (!utxo) {
      await rollbackItemState(db, itemType, entityId);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: `Could not find confirmed transparent UTXO for escrow address ${escrowAddress}.` },
        { status: 400 }
      );
    }

    // 6. Sign Transparent Input & Assemble Shielding Transaction (NU8 height-aware)
    const chainInfo = await zalletClient.getBlockchainInfo().catch(() => ({ blocks: 3685000 }));
    const consensusBranchId = await zalletClient.getActiveConsensusBranchId(chainInfo.blocks);
    // Bound expiryHeight server-side (SEC-06): allow the prepared expiryHeight only if within
    // [blocks + 5, blocks + 100] so a block arriving mid-proof doesn't invalidate the binding sig.
    const preparedExpiry = Number((body as any)?.pcztParams?.expiryHeight ?? (body as any)?.expiryHeight);
    const expiryHeight =
      Number.isFinite(preparedExpiry) &&
      preparedExpiry >= chainInfo.blocks + 5 &&
      preparedExpiry <= chainInfo.blocks + 100
        ? Math.floor(preparedExpiry)
        : chainInfo.blocks + 50;

    // Resolve live Ironwood/Orchard anchor (accept client's bundle anchor if valid 64-hex so
    // a block advancing during client Halo 2 proving doesn't reject a valid recent anchor)
    const liveAnchor = await zalletClient.getLiveOrchardAnchor().catch(() => undefined);
    const clientAnchor =
      typeof proofBundle?.anchorHex === "string" && /^[0-9a-fA-F]{64}$/.test(proofBundle.anchorHex)
        ? proofBundle.anchorHex
        : undefined;
    const anchorHex = clientAnchor || liveAnchor;

    let rawTxHex = "";

    // Extract raw Orchard address (86 hex characters)
    let recipientRawOrchardHex = "";
    try {
      recipientRawOrchardHex = await extractRawOrchardAddressHex(destAddress, wasm);
    } catch (addrErr: any) {
      console.warn("[pczt-finalize] Failed to extract raw Orchard receiver:", addrErr?.message);
    }

    const memoBuf = Buffer.alloc(512);
    memoBuf.write(itemDoc.memo || `VeilX Shielded Settlement ${entityId}`, 0, "utf8");
    const memoHex = memoBuf.toString("hex");

    const pcztParamsForWasm: ShieldingPcztParams = {
      itemType,
      itemId: entityId,
      transparentUtxo: utxo,
      payoutValueZats: expectedPayoutZats,
      feeZats: 10000,
      recipientRawOrchardHex,
      memoHex,
      expiryHeight,
      network: ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet",
      consensusBranchId,
      anchorHex,
    };

    // Method A: Native WASM engine finalize_shielding_transaction (canonical ZIP-244 BLAKE2b sighash)
    if (wasm && typeof (wasm as any).finalize_shielding_transaction === "function") {
      try {
        const finalizeRes = (wasm as any).finalize_shielding_transaction(
          pcztParamsForWasm,
          proofBundle,
          escrowPrivateKey
        );
        if (finalizeRes?.raw_tx_hex) {
          rawTxHex = finalizeRes.raw_tx_hex;
        } else if (typeof finalizeRes === "string") {
          rawTxHex = finalizeRes;
        }
      } catch (wasmErr: any) {
        console.error("[pczt-finalize] wasm.finalize_shielding_transaction failed:", wasmErr?.message || wasmErr);
      }
    }

    // Method B (arbitrary body.pcztSignedHex fallback) removed: always require WASM assembly.
    if (!rawTxHex) {
      await rollbackItemState(db, itemType, entityId, "Failed to assemble canonical V5 shielding transaction via WASM engine.");
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Failed to assemble canonical V5 shielding transaction. Native WASM finalization is required." },
        { status: 500 }
      );
    }

    // 7. Broadcast Raw Signed V5 Transaction via Node RPC
    let broadcastTxid = "";
    try {
      console.log(`[pczt-finalize] Broadcasting V5 shielding transaction for ${itemType} ${entityId}...`);
      const broadcastRes = await zalletClient.call<string>("sendrawtransaction", [rawTxHex]);

      if (broadcastRes && typeof broadcastRes === "string" && /^[0-9a-fA-F]{64}$/.test(broadcastRes.trim())) {
        broadcastTxid = broadcastRes.trim();
      } else if (ALLOW_PAYMENT_SIMULATION && typeof broadcastRes === "string" && broadcastRes.startsWith("sim_tx_")) {
        broadcastTxid = broadcastRes;
      } else {
        throw new Error(`TRANSACTION_BROADCAST_REJECTED: Node rejected transaction: ${JSON.stringify(broadcastRes)}`);
      }
    } catch (broadcastErr: any) {
      if (ALLOW_PAYMENT_SIMULATION) {
        broadcastTxid = `sim_tx_${crypto.randomBytes(28).toString("hex")}`;
      } else {
        console.error(`[pczt-finalize] Broadcast uncertain/failed:`, broadcastErr);
        // F03 Fail-Closed: Never roll back to FUNDED / SETTLING after broadcast submission;
        // a network timeout does not prove the transaction was rejected.
        await markUncertainBroadcastState(
          db,
          itemType,
          entityId,
          broadcastErr.message || "Broadcast outcome uncertain"
        );
        return NextResponse.json<PcztFinalizeResponse>(
          {
            success: false,
            error: `Transaction broadcast outcome uncertain: ${broadcastErr.message || broadcastErr}. Item kept locked in verification state for safety.`,
          },
          { status: 500 }
        );
      }
    }

    // 8. Invariant: Only update database status when a genuine 64-character hex txid is returned!
    const isGenuineHexTxid =
      /^[0-9a-fA-F]{64}$/.test(broadcastTxid) ||
      (ALLOW_PAYMENT_SIMULATION && broadcastTxid.startsWith("sim_tx_"));

    if (!isGenuineHexTxid) {
      await rollbackItemState(db, itemType, entityId, `Invalid non-hex txid returned: ${broadcastTxid}`);
      return NextResponse.json<PcztFinalizeResponse>(
        { success: false, error: "Transaction broadcast returned invalid transaction hash. State update prevented." },
        { status: 500 }
      );
    }

    // 9. F08 Finality: Record broadcast txid in non-terminal BROADCASTED / FORWARD_PENDING state;
    // /api/cron/reconcile promotes to CLAIMED / PAID / FULFILLED once confirmations >= 1.
    if (itemType === "tip") {
      await db.collection("tips").updateOne(
        { _id: new ObjectId(tipId) },
        {
          $set: {
            status: "BROADCASTED",
            claimTxid: broadcastTxid,
            payoutSubmittedAt: new Date(),
            claimedByXUserId: user?.xUserId || null,
            payoutError: null,
          },
        }
      );
    } else if (itemType === "paylink") {
      await db.collection("paymentlinks").updateOne(
        { slug: paylinkSlug },
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardTxid: broadcastTxid,
            paidAt: itemDoc.paidAt || new Date(),
            payoutError: null,
          },
        }
      );
    } else {
      await db.collection("paymentrequests").updateOne(
        { _id: new ObjectId(requestId) },
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardTxid: broadcastTxid,
            paidAt: itemDoc.paidAt || new Date(),
            payoutError: null,
          },
        }
      );
    }

    const explorerUrl = getExplorerUrl(broadcastTxid, ZCASH_NETWORK);
    console.log(`[pczt-finalize] ✓ Broadcasted ${itemType} ${entityId} with genuine TxID: ${broadcastTxid} (awaiting confirmation)`);

    return NextResponse.json<PcztFinalizeResponse>({
      success: true,
      txid: broadcastTxid,
      explorerUrl,
      status: "BROADCASTED",
    });
  } catch (err: any) {
    console.error("[pczt-finalize] Fatal unhandled error:", err);
    return NextResponse.json<PcztFinalizeResponse>(
      { success: false, error: err.message || "Failed to finalize PCZT transaction" },
      { status: 500 }
    );
  }
}

async function markUncertainBroadcastState(
  db: any,
  itemType: "tip" | "paylink" | "request",
  entityId: string,
  errorMsg?: string
) {
  try {
    if (itemType === "tip") {
      await db.collection("tips").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "PENDING_VERIFICATION", payoutError: errorMsg || "Broadcast outcome uncertain" } }
      );
    } else if (itemType === "paylink") {
      await db.collection("paymentlinks").updateOne(
        { slug: entityId },
        { $set: { status: "FORWARD_PENDING", payoutError: errorMsg || "Broadcast outcome uncertain" } }
      );
    } else {
      await db.collection("paymentrequests").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "FORWARD_PENDING", payoutError: errorMsg || "Broadcast outcome uncertain" } }
      );
    }
  } catch (err) {
    console.error(`[markUncertainBroadcastState] Failed to lock ${itemType} ${entityId}:`, err);
  }
}

async function rollbackItemState(db: any, itemType: "tip" | "paylink" | "request", entityId: string, errorMsg?: string) {
  try {
    if (itemType === "tip") {
      await db.collection("tips").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "FUNDED", payoutError: errorMsg || null } }
      );
    } else if (itemType === "paylink") {
      await db.collection("paymentlinks").updateOne(
        { slug: entityId },
        { $set: { status: "SETTLING", payoutError: errorMsg || null } }
      );
    } else {
      await db.collection("paymentrequests").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "SETTLING", payoutError: errorMsg || null } }
      );
    }
  } catch (err) {
    console.error(`[rollbackItemState] Failed to roll back ${itemType} ${entityId}:`, err);
  }
}

async function suspendItemState(db: any, itemType: "tip" | "paylink" | "request", entityId: string, reason: string) {
  try {
    if (itemType === "tip") {
      await db.collection("tips").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "FUNDED", payoutError: reason } }
      );
    } else if (itemType === "paylink") {
      await db.collection("paymentlinks").updateOne(
        { slug: entityId },
        { $set: { status: "SETTLING", payoutError: reason } }
      );
    } else {
      await db.collection("paymentrequests").updateOne(
        { _id: new ObjectId(entityId) },
        { $set: { status: "SETTLING", payoutError: reason } }
      );
    }
  } catch (err) {
    console.error(`[suspendItemState] Failed to suspend ${itemType} ${entityId}:`, err);
  }
}
