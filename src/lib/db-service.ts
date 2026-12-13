import { connectToDatabase } from "@/lib/mongodb";
import mongoose from "mongoose";
import { Tip, ITip } from "@/models/Tip";
import { PaymentRequest, IPaymentRequest } from "@/models/PaymentRequest";
import { PaymentLink, IPaymentLink } from "@/models/PaymentLink";
import { generateValidZcashAddress, validateZcashAddress, zallet, ALLOW_PAYMENT_SIMULATION, ZCASH_NETWORK } from "@/lib/zcash";
const ACTIVE_NETWORK: "mainnet" | "testnet" = ZCASH_NETWORK === "testnet" ? "testnet" : "mainnet";
import { deriveTipEscrowKeypair, deriveTransparentEscrowKey } from "@/lib/escrow/tip-escrow-keys";
import { checkPayoutCircuitBreaker } from "@/lib/escrow/circuit-breaker";
import { nearIntents } from "@/lib/near-intents";
import { SUPPORTED_SWAP_TOKENS } from "@/types/swap";
import crypto from "crypto";

// In-memory persistent fallback store for development when MongoDB is offline
interface InMemoryStore {
  tips: any[];
  requests: any[];
  paylinks: any[];
  usedTxids: Set<string>;
}

declare global {
  // eslint-disable-next-line no-var
  var __memoryStore: InMemoryStore | undefined;
}

if (!global.__memoryStore) {
  global.__memoryStore = {
    tips: [],
    requests: [],
    paylinks: [],
    usedTxids: new Set<string>(),
  };
}

const memoryStore = global.__memoryStore;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

/**
 * Checks across all collections if a txid has already been used for settlement or payout forwarding
 */
async function isTxidAlreadyUsed(txid: string, excludeId?: string): Promise<boolean> {
  const cleanTxid = txid.trim();

  // Check in-memory store for unit test & local mock environments
  const inMemReq = memoryStore.requests.find(
    (r) => (r.paidTxid === cleanTxid || r.forwardTxid === cleanTxid) && r._id !== excludeId && r.id !== excludeId
  );
  const inMemLink = memoryStore.paylinks.find(
    (l) => (l.paidTxid === cleanTxid || l.forwardTxid === cleanTxid) && l.slug !== excludeId && l._id !== excludeId
  );
  const inMemTip = memoryStore.tips.find(
    (t) => (t.claimTxid === cleanTxid || t.fundingTxid === cleanTxid) && t._id !== excludeId && t.id !== excludeId
  );
  if (inMemReq || inMemLink || inMemTip) {
    return true;
  }

  try {
    await connectToDatabase();
    const isObjId = !!(excludeId && mongoose.Types.ObjectId.isValid(excludeId));
    const [existingReq, existingLink, existingTip] = await Promise.all([
      PaymentRequest.findOne({
        $or: [{ paidTxid: cleanTxid }, { forwardTxid: cleanTxid }],
        ...(isObjId ? { _id: { $ne: excludeId } } : {}),
      }).lean(),
      PaymentLink.findOne({
        $or: [{ paidTxid: cleanTxid }, { forwardTxid: cleanTxid }],
        ...(excludeId ? { slug: { $ne: excludeId } } : {}),
      }).lean(),
      Tip.findOne({
        $or: [{ claimTxid: cleanTxid }, { fundingTxid: cleanTxid }],
        ...(isObjId ? { _id: { $ne: excludeId } } : {}),
      }).lean(),
    ]);

    if (existingReq || existingLink || existingTip) {
      return true;
    }
  } catch (e) {
    if (IS_PRODUCTION) {
      throw new Error("DATABASE_UNAVAILABLE: Cannot verify transaction uniqueness.");
    }
  }

  return false;
}

export const dbService = {
  // --- TIPS ---
  async getTips(username?: string, userId?: string, includeUnfunded = false) {
    try {
      await connectToDatabase();

      // Auto-heal stale unbroadcasted claims older than 5 mins
      const staleThreshold = new Date(Date.now() - 90 * 1000);
      await Tip.updateMany(
        {
          status: { $in: ["CLAIMING", "PENDING_VERIFICATION"] },
          payoutOpid: { $exists: false },
          payoutSubmittedAt: { $lt: staleThreshold },
        },
        {
          $set: { status: "FUNDED", claimLockId: undefined, payoutError: undefined },
        }
      ).catch(() => {});

      const filter: any = {};
      if (!includeUnfunded) {
        filter.status = { $in: ["FUNDING_DETECTED", "FUNDED", "CLAIMING", "CLAIMED", "PENDING_VERIFICATION"] };
      }
      if (userId || username) {
        const clean = username ? username.replace("@", "").trim() : "";
        const handleRegex = clean ? new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") : null;
        filter.$or = [
          ...(userId ? [{ senderUserId: userId }] : []),
          ...(handleRegex ? [
            { recipientUsernameSnapshot: handleRegex },
            { senderUsernameSnapshot: handleRegex },
          ] : []),
        ];
      }
      const tips = await Tip.find(filter).sort({ createdAt: -1 }).limit(50).lean();
      if (tips && tips.length > 0) {
        for (let i = 0; i < tips.length; i++) {
          const t = tips[i];
          if (t.status === "FUNDING_DETECTED") {
            let hasConfirmed = false;
            if (t.fundingTxid) {
              try {
                const rawTx = await zallet.call<any>("getrawtransaction", [t.fundingTxid, 1]);
                if (rawTx?.confirmations && rawTx.confirmations >= 1) {
                  hasConfirmed = true;
                }
              } catch {}
            }
            if (hasConfirmed) {
              await Tip.findByIdAndUpdate(t._id, { $set: { status: "FUNDED", updatedAt: new Date() } }).catch(() => {});
              t.status = "FUNDED";
            }
          }
        }
      }
      return tips || [];
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving tips.");
      }
    }

    if (IS_PRODUCTION) {
      return [];
    }

    // In-memory development fallback (only reached if MongoDB is unreachable)
    const validStatuses = new Set(["FUNDING_DETECTED", "FUNDED", "CLAIMING", "CLAIMED", "PENDING_VERIFICATION"]);
    const list = username
      ? memoryStore.tips.filter(
          (t) =>
            (includeUnfunded || validStatuses.has(t.status)) &&
            (t.recipientUsernameSnapshot?.toLowerCase() === username.replace("@", "").trim().toLowerCase() ||
             t.senderUsernameSnapshot?.toLowerCase() === username.replace("@", "").trim().toLowerCase())
        )
      : (includeUnfunded ? memoryStore.tips : memoryStore.tips.filter((t) => validStatuses.has(t.status)));

    return list;
  },

  async confirmTipFunding(tipId: string, fundingTxid: string, blockHeight?: number) {
    if (!fundingTxid || !fundingTxid.trim()) {
      throw new Error("TRANSACTION_HASH_REQUIRED: A valid on-chain transaction hash is required.");
    }
    const cleanTxid = fundingTxid.trim();

    // 1. Fetch tip to check state and expected params
    const tip = await this.getTipById(tipId);
    if (!tip) {
      throw new Error("TIP_NOT_FOUND: Could not locate tip record to confirm funding.");
    }
    if (tip.status === "FUNDED") {
      if (tip.fundingTxid === cleanTxid) return tip; // Idempotent
      throw new Error("TIP_ALREADY_FUNDED: This tip has already been funded with another transaction.");
    }
    if (tip.status !== "CREATED" && tip.status !== "FUNDING_DETECTED") {
      throw new Error(`TIP_CANNOT_BE_FUNDED: Tip status is '${tip.status}' and cannot be transitioned to FUNDED.`);
    }

    // 2. Uniqueness check: reject if txid was already used for another tip or invoice
    const alreadyUsed = await isTxidAlreadyUsed(cleanTxid, tipId);
    if (alreadyUsed) {
      throw new Error("DUPLICATE_TXID_REUSE: This transaction ID has already been used for settlement.");
    }

    // 3. Server-side payment verification (allow 0-conf mempool detection)
    const verification = await zallet.verifyPaymentTransaction({
      txid: cleanTxid,
      expectedAddress: tip.escrowDepositAddress || tip.escrowAddress,
      expectedAmountZec: tip.amountZec,
      minConfirmations: 0,
    });

    if (!verification.verified) {
      throw new Error(`PAYMENT_VERIFICATION_FAILED: ${verification.reason || "Transaction could not be verified on-chain."}`);
    }

    // Strict 1-confirmation requirement: NEVER promote 0-conf mempool transactions to FUNDED
    const isMempool = verification.confirmations === 0 || verification.detectedInMempool === true;
    const targetStatus = isMempool ? "FUNDING_DETECTED" : "FUNDED";

    // Bug 3 Resolution: Record actual deposited amount so excess funds / overpayments are never trapped in escrow
    const finalizedAmountZec = (verification.actualAmountZec && verification.actualAmountZec > 0)
      ? verification.actualAmountZec
      : tip.amountZec;

    // 4. Update status to FUNDED (if confirmed) or FUNDING_DETECTED (if in mempool)
    try {
      await connectToDatabase();
      const updated = await Tip.findOneAndUpdate(
        { _id: tipId, status: { $in: ["CREATED", "FUNDING_DETECTED"] } },
        {
          $set: {
            status: targetStatus,
            amountZec: finalizedAmountZec,
            amountZats: Math.round(finalizedAmountZec * 100000000),
            fundingTxid: cleanTxid,
            fundingBlockHeight: blockHeight || verification.blockHeight,
            updatedAt: new Date(),
          },
        },
        { new: true }
      ).lean();

      if (updated) {
        memoryStore.usedTxids.add(cleanTxid);
        return updated;
      }
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database error while confirming tip funding.");
      }
    }

    if (IS_PRODUCTION) {
      throw new Error("DATABASE_ERROR: Could not confirm tip funding in primary database.");
    }

    const inMem = memoryStore.tips.find((t) => t._id === tipId || t.id === tipId);
    if (inMem) {
      inMem.status = targetStatus;
      inMem.amountZec = finalizedAmountZec;
      inMem.amountZats = Math.round(finalizedAmountZec * 100000000);
      inMem.fundingTxid = cleanTxid;
      inMem.fundingBlockHeight = blockHeight || verification.blockHeight;
      inMem.updatedAt = new Date();
      memoryStore.usedTxids.add(cleanTxid);
      return inMem;
    }

    throw new Error("TIP_NOT_FOUND: Could not locate tip record to confirm funding.");
  },

  async promoteTipToFunded(tipId: string, fundingTxid?: string) {
    try {
      await connectToDatabase();
      const updateData: any = { status: "FUNDED", updatedAt: new Date() };
      if (fundingTxid) updateData.fundingTxid = fundingTxid.trim().toLowerCase();
      const updated = await Tip.findByIdAndUpdate(
        tipId,
        { $set: updateData },
        { new: true }
      ).lean();
      if (updated) {
        if (fundingTxid) memoryStore.usedTxids.add(fundingTxid.trim().toLowerCase());
        return updated;
      }
    } catch (e) {
      if (IS_PRODUCTION) console.warn("[dbService] promoteTipToFunded warning:", e);
    }

    const inMem = memoryStore.tips.find((t) => t._id === tipId || t.id === tipId);
    if (inMem) {
      inMem.status = "FUNDED";
      inMem.updatedAt = new Date();
      if (fundingTxid) inMem.fundingTxid = fundingTxid.trim().toLowerCase();
      return inMem;
    }
    return null;
  },

  async getTipById(tipId: string) {
    try {
      await connectToDatabase();
      const tip = await Tip.findById(tipId).lean();
      if (tip) return tip;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving tip.");
      }
    }

    if (IS_PRODUCTION) return null;
    return memoryStore.tips.find((t) => t._id === tipId || t.id === tipId) || null;
  },

  async createTip(params: {
    senderUserId?: string;
    senderUsername?: string;
    recipientXUserId: string;
    recipientUsername: string;
    amountZec: number;
    isAnonymous?: boolean;
    memo?: string;
  }) {
    const tipId = new mongoose.Types.ObjectId().toString();
    const { address: tipTransparentEscrow } = deriveTipEscrowKeypair(tipId, ACTIVE_NETWORK);
    const amountZats = Math.round(params.amountZec * 100000000);

    const tipPayload: any = {
      _id: tipId,
      senderUserId: params.senderUserId,
      senderUsernameSnapshot: params.senderUsername,
      recipientXUserId: params.recipientXUserId,
      recipientUsernameSnapshot: params.recipientUsername.replace("@", ""),
      amountZats,
      amountZec: params.amountZec,
      isAnonymous: params.isAnonymous ?? true,
      memo: params.memo,
      escrowAddress: tipTransparentEscrow,
      escrowDepositAddress: tipTransparentEscrow,
      transparentDepositAddress: tipTransparentEscrow,
      diversifierIndex: "0000000000000000000000",
      status: "CREATED" as const,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await connectToDatabase();
      const created = await Tip.create(tipPayload);
      return created.toObject();
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error: failed to persist tip record.");
      }

      // Store in memory fallback (dev only)
      const inMemTip = {
        id: tipId,
        ...tipPayload,
        _id: tipId,
      };
      memoryStore.tips.unshift(inMemTip);
      return inMemTip;
    }
  },

  /**
   * Concurrency-safe durable tip claim flow with Crash-Safe intermediate states
   * Enforces:
   * 1. Claimant owns the tip's recipientXUserId
   * 2. Tip status is strictly FUNDED
   * 3. Atomically sets status to CLAIMING to prevent duplicate concurrent payouts
   * 4. Dispatches payout to Zcash node (handling async opid or direct txid)
   * 5. If outcome is uncertain or fails unexpectedly: enters PENDING_VERIFICATION (never blindly resetting to FUNDED)
   * 6. If payout succeeds: finalizes status to CLAIMED with claimTxid
   */
  async claimTip(params: {
    tipId: string;
    recipientShieldedAddress?: string;
    payoutMode?: "zec" | "evm";
    evmTokenId?: string;
    recipientEvmAddress?: string;
    claimantXUserId: string;
    claimantUsername?: string;
  }) {
    const { tipId, claimantXUserId } = params;
    const payoutMode = params.payoutMode === "evm" ? "evm" : "zec";
    const recipientShieldedAddress = params.recipientShieldedAddress || "";

    if (payoutMode === "evm") {
      if (!params.recipientEvmAddress || !/^0x[a-fA-F0-9]{40}$/.test(params.recipientEvmAddress)) {
        throw new Error("INVALID_EVM_ADDRESS: Recipient EVM address must be a valid 0x... address.");
      }
      if (!params.evmTokenId || !SUPPORTED_SWAP_TOKENS.some((t) => t.id === params.evmTokenId)) {
        throw new Error("UNSUPPORTED_SWAP_TOKEN: Selected EVM payout token is not supported.");
      }
    } else if (!validateZcashAddress(recipientShieldedAddress)) {
      throw new Error("INVALID_RECIPIENT_ADDRESS: Provided address is not a valid Zcash shielded or transparent address.");
    }

    // Verify emergency circuit breaker before any state mutation or locking
    checkPayoutCircuitBreaker();

    const MINING_FEE_ZEC = 0.0001;
    const singleLockId = "lock_" + crypto.randomUUID();
    let isMongo = false;
    let tipDoc: any = null;

    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot process financial claim while database is offline.");
      }
    }

    if (isMongo) {
      let tip = await Tip.findById(tipId);
      if (!tip) {
        throw new Error("TIP_NOT_FOUND: The requested tip does not exist.");
      }

      const claimantHandle = (params.claimantUsername || "").replace("@", "").toLowerCase();
      const hasNumericRecipientId = typeof tip.recipientXUserId === "string" && /^\d+$/.test(tip.recipientXUserId);
      const isIdMatch = tip.recipientXUserId === claimantXUserId;
      const isHandleMatch = !hasNumericRecipientId && Boolean(
        claimantHandle && (
          tip.recipientXUserId.toLowerCase() === claimantHandle ||
          (tip.recipientUsernameSnapshot && tip.recipientUsernameSnapshot.toLowerCase() === claimantHandle)
        )
      );

      if (!isIdMatch && !isHandleMatch) {
        throw new Error("UNAUTHORIZED_CLAIMANT: Authenticated 𝕏 user does not match the tip recipient.");
      }

      if (tip.status === "CLAIMED") {
        throw new Error("TIP_ALREADY_CLAIMED: This tip has already been claimed and paid out.");
      }

      if (tip.status === "EXPIRED" || (tip.expiresAt && Date.now() > new Date(tip.expiresAt).getTime())) {
        throw new Error("TIP_EXPIRED: The 30-day claim window for this tip has expired. Unclaimed funds cannot be claimed.");
      }

      if (tip.status === "CLAIMING" || tip.status === "PENDING_VERIFICATION") {
        const CLAIM_GRACE_PERIOD_MS = 90 * 1000;
        const lockedAt = tip.payoutSubmittedAt
          ? new Date(tip.payoutSubmittedAt).getTime()
          : (tip.updatedAt ? new Date(tip.updatedAt).getTime() : 0);
        const isStale = !tip.payoutOpid && (Date.now() - lockedAt > CLAIM_GRACE_PERIOD_MS);

        if (isStale) {
          const healed = await Tip.findByIdAndUpdate(
            tipId,
            { $set: { status: "FUNDED", claimLockId: undefined, payoutError: undefined } },
            { new: true }
          );
          if (healed) tip = healed;
        } else {
          throw new Error("TIP_CLAIM_IN_PROGRESS: A claim for this tip is currently being processed or pending verification.");
        }
      }

      if (tip.status !== "FUNDED") {
        throw new Error(`TIP_NOT_FUNDED: Tip cannot be claimed because its current status is '${tip.status}'.`);
      }

      if (tip.fundingTxid && tip.fundingTxid.startsWith("sim_tx_")) {
        if (IS_PRODUCTION || process.env.NEXT_PUBLIC_ZCASH_NETWORK === "mainnet") {
          throw new Error("CANNOT_CLAIM_SIMULATED_TIP: Simulated test tips cannot be claimed for real funds on Mainnet.");
        }
      }

      if (tip.amountZec <= MINING_FEE_ZEC) {
        throw new Error(`AMOUNT_TOO_SMALL: Tip amount (${tip.amountZec} ZEC) must exceed the mining fee of ${MINING_FEE_ZEC} ZEC.`);
      }

      // Atomic Lock: transition status from FUNDED -> CLAIMING with claimLockId
      const lockedTip = await Tip.findOneAndUpdate(
        { _id: tipId, status: "FUNDED" },
        {
          $set: {
            status: "CLAIMING",
            claimLockId: singleLockId,
            claimAttemptAt: new Date(),
            recipientXUserId: claimantXUserId,
            payoutSubmittedAt: new Date(),
          },
        },
        { new: true }
      );

      if (!lockedTip) {
        throw new Error("CONCURRENT_CLAIM_PREVENTED: Tip state changed during claim initialization.");
      }

      tipDoc = lockedTip;
    } else {
      const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
      if (inMemIndex === -1) {
        throw new Error("TIP_NOT_FOUND: The requested tip does not exist.");
      }

      const inMemTip = memoryStore.tips[inMemIndex];
      const claimantHandle = (params.claimantUsername || "").replace("@", "").toLowerCase();
      const isIdMatch = inMemTip.recipientXUserId === claimantXUserId;
      const isHandleMatch = claimantHandle && (
        inMemTip.recipientXUserId.toLowerCase() === claimantHandle ||
        (inMemTip.recipientUsernameSnapshot && inMemTip.recipientUsernameSnapshot.toLowerCase() === claimantHandle)
      );

      if (!isIdMatch && !isHandleMatch) {
        throw new Error("UNAUTHORIZED_CLAIMANT: Authenticated 𝕏 user does not match the tip recipient.");
      }

      if (inMemTip.status === "CLAIMED") {
        throw new Error("TIP_ALREADY_CLAIMED: This tip has already been claimed.");
      }

      if (inMemTip.status === "EXPIRED" || (inMemTip.expiresAt && Date.now() > new Date(inMemTip.expiresAt).getTime())) {
        throw new Error("TIP_EXPIRED: The 30-day claim window for this tip has expired. Unclaimed funds cannot be claimed.");
      }

      if (inMemTip.status === "CLAIMING" || inMemTip.status === "PENDING_VERIFICATION") {
        throw new Error("TIP_CLAIM_IN_PROGRESS: A claim for this tip is currently being processed or pending verification.");
      }

      if (inMemTip.status !== "FUNDED") {
        throw new Error(`TIP_NOT_FUNDED: Tip cannot be claimed because its current status is '${inMemTip.status}'.`);
      }

      if (inMemTip.amountZec <= MINING_FEE_ZEC) {
        throw new Error(`AMOUNT_TOO_SMALL: Tip amount (${inMemTip.amountZec} ZEC) must exceed the mining fee of ${MINING_FEE_ZEC} ZEC.`);
      }

      inMemTip.status = "CLAIMING";
      inMemTip.claimLockId = singleLockId;
      inMemTip.claimAttemptAt = new Date();
      inMemTip.recipientXUserId = claimantXUserId;
      inMemTip.payoutSubmittedAt = new Date();
      tipDoc = inMemTip;
    }

    const netPayoutZec = Math.round((tipDoc.amountZec - MINING_FEE_ZEC) * 100000000) / 100000000;

    // Dispatch Payout directly from the Tip's Unique Escrow Address
    try {
      const tipKey = deriveTipEscrowKeypair(tipId, ACTIVE_NETWORK);
      const tipEscrowAddr = tipDoc.transparentDepositAddress || tipDoc.escrowDepositAddress || tipKey.address;

      let targetOnChainZecAddress = recipientShieldedAddress;
      let evmSwapDepositAddress: string | undefined;
      let estimatedEvmOutput: string | undefined;

      if (payoutMode === "evm") {
        if (ALLOW_PAYMENT_SIMULATION || process.env.NODE_ENV === "test") {
          evmSwapDepositAddress = tipEscrowAddr;
          targetOnChainZecAddress = tipEscrowAddr;
          estimatedEvmOutput = "0.0000";
        } else {
          const { quoteResponse } = await nearIntents.requestZecToEvmQuote({
            toTokenId: params.evmTokenId!,
            zecAmount: netPayoutZec,
            recipientEvmAddress: params.recipientEvmAddress!,
            refundZecAddress: tipEscrowAddr,
          });
          if (!quoteResponse.quote?.depositAddress) {
            throw new Error("ONE_CLICK_QUOTE_MISSING_DEPOSIT: NEAR Intents 1Click did not return a ZEC deposit address.");
          }
          evmSwapDepositAddress = quoteResponse.quote.depositAddress;
          targetOnChainZecAddress = quoteResponse.quote.depositAddress;
          estimatedEvmOutput = quoteResponse.quote.amountOutFormatted;
        }
      }

      const payoutResult = await zallet.sendShieldedPayout(
        targetOnChainZecAddress,
        netPayoutZec,
        payoutMode === "evm" ? undefined : (tipDoc.memo || "VeilX Shielded Claim"),
        undefined,
        tipDoc.fundingTxid,
        tipEscrowAddr,
        tipKey.privateKeyHex
      );

      if (payoutResult.isAsync && payoutResult.opid) {
        // Asynchronous operation on node: transition to PENDING_VERIFICATION with durable opid
        if (isMongo) {
          await Tip.findByIdAndUpdate(tipId, {
            $set: {
              status: "PENDING_VERIFICATION",
              payoutOpid: payoutResult.opid,
              recipientShieldedAddress: payoutMode === "evm" ? params.recipientEvmAddress : recipientShieldedAddress,
            },
          });
        } else {
          const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
          memoryStore.tips[inMemIndex].status = "PENDING_VERIFICATION";
          memoryStore.tips[inMemIndex].payoutOpid = payoutResult.opid;
          memoryStore.tips[inMemIndex].recipientShieldedAddress =
            payoutMode === "evm" ? params.recipientEvmAddress : recipientShieldedAddress;
        }

        return {
          success: true,
          status: "PENDING_VERIFICATION",
          payoutOpid: payoutResult.opid,
          message: "Payout submitted to Zcash node and is pending verification.",
        };
      }

      const payoutTxid = payoutResult.txid!;

      if (payoutMode === "evm" && evmSwapDepositAddress && !(ALLOW_PAYMENT_SIMULATION || process.env.NODE_ENV === "test")) {
        nearIntents
          .submitDepositTx({
            txHash: payoutTxid,
            depositAddress: evmSwapDepositAddress,
          })
          .catch((e) => console.warn("[1Click Leg 2] submitDepositTx notice:", e?.message || e));
      }

      const savedRecipient = payoutMode === "evm" ? params.recipientEvmAddress! : recipientShieldedAddress;

      // Finalize State to CLAIMED
      if (isMongo) {
        const finalized = await Tip.findByIdAndUpdate(
          tipId,
          {
            $set: {
              status: "CLAIMED",
              recipientShieldedAddress: savedRecipient,
              claimTxid: payoutTxid,
              claimedAt: new Date(),
            },
          },
          { new: true }
        ).lean();

        memoryStore.usedTxids.add(payoutTxid);
        return {
          success: true,
          tip: finalized,
          claimTxid: payoutTxid,
          payoutMode,
          evmSwapDepositAddress,
          estimatedEvmOutput,
        };
      } else {
        const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
        memoryStore.tips[inMemIndex].status = "CLAIMED";
        memoryStore.tips[inMemIndex].recipientShieldedAddress = savedRecipient;
        memoryStore.tips[inMemIndex].claimTxid = payoutTxid;
        memoryStore.tips[inMemIndex].claimedAt = new Date();
        memoryStore.usedTxids.add(payoutTxid);

        return {
          success: true,
          tip: memoryStore.tips[inMemIndex],
          claimTxid: payoutTxid,
          payoutMode,
          evmSwapDepositAddress,
          estimatedEvmOutput,
        };
      }
    } catch (payoutError: any) {
      // Safe Handling on Payout Error:
      // Mark as PENDING_VERIFICATION with error message to prevent blind double-payouts
      if (isMongo) {
        await Tip.findByIdAndUpdate(tipId, {
          $set: {
            status: "PENDING_VERIFICATION",
            payoutError: payoutError.message || "Payout dispatch error",
          },
        });
      } else {
        const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
        if (inMemIndex !== -1) {
          memoryStore.tips[inMemIndex].status = "PENDING_VERIFICATION";
          memoryStore.tips[inMemIndex].payoutError = payoutError.message || "Payout dispatch error";
        }
      }

      throw new Error(`PAYOUT_DISPATCH_UNCERTAIN: ${payoutError.message || "Transaction outcome is uncertain. Tip marked PENDING_VERIFICATION for safety."}`);
    }
  },

  /**
   * Concurrency-safe sequential queue & sweep flow for all funded tips of a creator.
   * Bug 1 Resolution: Eliminates stranded funds by processing each tip's unique transparent escrow UTXO
   * individually through the claim pipeline, signing with its derived key, and disbursing into Orchard pool.
   */
  async claimAllTips(params: {
    claimantXUserId: string;
    recipientShieldedAddress: string;
    claimantUsername?: string;
  }) {
    const { claimantXUserId, recipientShieldedAddress } = params;

    // Verify circuit breaker before any operations
    checkPayoutCircuitBreaker();

    if (!validateZcashAddress(recipientShieldedAddress)) {
      throw new Error("INVALID_RECIPIENT_ADDRESS: Provided address is not a valid Zcash shielded or transparent address.");
    }

    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot process financial claim while database is offline.");
      }
    }

    const claimantHandle = (params.claimantUsername || "").replace("@", "").toLowerCase();
    const now = new Date();
    let targetTips: any[] = [];

    // 1. Find all eligible, non-expired FUNDED tips for this claimant (matching xUserId or handle)
    if (isMongo) {
      const recipientConditions: any[] = [{ recipientXUserId: claimantXUserId }];
      if (claimantHandle) {
        const escapedHandle = claimantHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        recipientConditions.push({ recipientXUserId: claimantHandle });
        recipientConditions.push({ recipientUsernameSnapshot: new RegExp(`^${escapedHandle}$`, "i") });
      }

      const tipFilter: any = {
        $or: recipientConditions,
        status: "FUNDED",
        $and: [
          { $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] },
        ],
      };

      if (IS_PRODUCTION || process.env.NEXT_PUBLIC_ZCASH_NETWORK === "mainnet") {
        tipFilter.fundingTxid = { $not: /^sim_tx_/ };
      }

      targetTips = await Tip.find(tipFilter).lean();
    } else {
      targetTips = memoryStore.tips.filter((t) => {
        const isMatch =
          t.recipientXUserId === claimantXUserId ||
          (claimantHandle && (
            t.recipientXUserId.toLowerCase() === claimantHandle ||
            (t.recipientUsernameSnapshot && t.recipientUsernameSnapshot.toLowerCase() === claimantHandle)
          ));
        const notSimulated =
          !(IS_PRODUCTION || process.env.NEXT_PUBLIC_ZCASH_NETWORK === "mainnet") ||
          !t.fundingTxid?.startsWith("sim_tx_");
        return isMatch && t.status === "FUNDED" && notSimulated && (!t.expiresAt || new Date(t.expiresAt) > now);
      });
    }

    if (!targetTips.length) {
      throw new Error("NO_CLAIMABLE_TIPS: You do not have any pending funded tips to claim.");
    }

    // 2. Sequential Queue / Sweep: Each tip's unique transparent escrow UTXO is individually
    // prepared, proven, signed, and disbursed into the recipient's Orchard pool.
    const results: any[] = [];
    const successfulTips: any[] = [];
    let totalClaimedZec = 0;

    for (const tip of targetTips) {
      const tipId = (tip._id || tip.id).toString();
      try {
        const claimRes = await this.claimTip({
          tipId,
          recipientShieldedAddress,
          claimantXUserId,
          claimantUsername: params.claimantUsername,
        });
        results.push({ tipId, ...claimRes });
        if (claimRes.tip) successfulTips.push(claimRes.tip);
        const netZec = Math.max(0, Math.round(((tip.amountZec || 0) - 0.0001) * 1e8) / 1e8);
        totalClaimedZec += netZec;
      } catch (err: any) {
        results.push({ tipId, success: false, error: err.message || "Failed to claim tip" });
      }
    }

    const primaryClaimTxid =
      successfulTips[0]?.claimTxid ||
      results.find((r: any) => r.claimTxid)?.claimTxid ||
      successfulTips[0]?.fundingTxid;

    return {
      success: successfulTips.length > 0,
      count: successfulTips.length,
      totalCount: targetTips.length,
      totalAmountZec: Math.round(totalClaimedZec * 1e8) / 1e8,
      claimTxid: primaryClaimTxid,
      results,
      tips: successfulTips,
    };
  },

  /**
   * Reconciles a tip in CLAIMING or PENDING_VERIFICATION state
   */
  async reconcileTipClaim(tipId: string) {
    const tip = await this.getTipById(tipId);
    if (!tip) throw new Error("TIP_NOT_FOUND");
    if (tip.status !== "CLAIMING" && tip.status !== "PENDING_VERIFICATION") {
      return { status: tip.status, tip };
    }

    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE");
      }
    }

    if (tip.payoutOpid) {
      const opStatus = await zallet.pollOperationStatus(tip.payoutOpid, 1, 0);
      if (opStatus.status === "success" && opStatus.txid) {
        // Success: finalize to CLAIMED
        if (isMongo) {
          const updated = await Tip.findByIdAndUpdate(
            tipId,
            { $set: { status: "CLAIMED", claimTxid: opStatus.txid, claimedAt: new Date() } },
            { new: true }
          ).lean();
          return { status: "CLAIMED", claimTxid: opStatus.txid, tip: updated };
        } else {
          const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
          if (inMemIndex !== -1) {
            memoryStore.tips[inMemIndex].status = "CLAIMED";
            memoryStore.tips[inMemIndex].claimTxid = opStatus.txid;
            memoryStore.tips[inMemIndex].claimedAt = new Date();
            return { status: "CLAIMED", claimTxid: opStatus.txid, tip: memoryStore.tips[inMemIndex] };
          }
        }
      }

      if (opStatus.status === "failed") {
        // Definitively failed: safe to transition back to FUNDED
        if (isMongo) {
          const updated = await Tip.findByIdAndUpdate(
            tipId,
            { $set: { status: "FUNDED", claimLockId: undefined, payoutError: opStatus.error, payoutOpid: undefined } },
            { new: true }
          ).lean();
          return { status: "FUNDED", error: opStatus.error, tip: updated };
        } else {
          const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
          if (inMemIndex !== -1) {
            memoryStore.tips[inMemIndex].status = "FUNDED";
            memoryStore.tips[inMemIndex].claimLockId = undefined;
            memoryStore.tips[inMemIndex].payoutError = opStatus.error;
            memoryStore.tips[inMemIndex].payoutOpid = undefined;
            return { status: "FUNDED", error: opStatus.error, tip: memoryStore.tips[inMemIndex] };
          }
        }
      }
    } else {
      // If no payoutOpid was recorded yet, check if claim is still in-flight within proof generation grace period (5 mins)
      const CLAIM_GRACE_PERIOD_MS = 90 * 1000;
      const lockedAt = tip.payoutSubmittedAt
        ? new Date(tip.payoutSubmittedAt).getTime()
        : (tip.updatedAt ? new Date(tip.updatedAt).getTime() : 0);
      const isStale = (Date.now() - lockedAt) > CLAIM_GRACE_PERIOD_MS;

      if (!isStale) {
        return { status: tip.status, message: "Claim still in-flight within proof generation grace period", tip };
      }

      // Truly stale/interrupted before dispatch - roll back to FUNDED
      if (isMongo) {
        const updated = await Tip.findByIdAndUpdate(
          tipId,
          { $set: { status: "FUNDED", claimLockId: undefined, payoutError: "Interrupted before dispatch (timed out)" } },
          { new: true }
        ).lean();
        return { status: "FUNDED", message: "Rolled back to FUNDED due to missing opid after grace period", tip: updated };
      } else {
        const inMemIndex = memoryStore.tips.findIndex((t) => t._id === tipId || t.id === tipId);
        if (inMemIndex !== -1) {
          memoryStore.tips[inMemIndex].status = "FUNDED";
          memoryStore.tips[inMemIndex].claimLockId = undefined;
          memoryStore.tips[inMemIndex].payoutError = "Interrupted before dispatch (timed out)";
          return { status: "FUNDED", message: "Rolled back to FUNDED due to missing opid after grace period", tip: memoryStore.tips[inMemIndex] };
        }
      }
    }

    return { status: tip.status, message: "Reconciliation still pending", tip };
  },

  /**
   * Scans and reconciles all pending tip payouts across the system
   */
  async reconcilePendingTips() {
    let pendingTips: any[] = [];
    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
      pendingTips = await Tip.find({
        status: { $in: ["CLAIMING", "PENDING_VERIFICATION"] },
      }).limit(50).lean();
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot query pending tips for reconciliation.");
      }
    }

    if (!isMongo) {
      pendingTips = memoryStore.tips.filter(
        (t) => t.status === "CLAIMING" || t.status === "PENDING_VERIFICATION" || t.status === "FUNDING_DETECTED"
      );
    }

    const results = [];
    for (const tip of pendingTips) {
      const id = (tip._id || tip.id).toString();
      try {
        if (tip.status === "FUNDING_DETECTED") {
          let hasMinedBlock = false;
          if (tip.fundingTxid) {
            try {
              const rawTx = await zallet.call<any>("getrawtransaction", [tip.fundingTxid, 1]);
              if (rawTx?.confirmations && rawTx.confirmations >= 1) {
                hasMinedBlock = true;
              }
            } catch {
              // Node unavailable or 0-conf
            }
          }
          if (hasMinedBlock) {
            await this.promoteTipToFunded(id, tip.fundingTxid);
            results.push({ tipId: id, status: "FUNDED", reason: "block_confirmed" });
          } else {
            results.push({ tipId: id, status: "FUNDING_DETECTED", message: "Awaiting on-chain block confirmation" });
          }
          continue;
        }

        const res = await this.reconcileTipClaim(id);
        results.push({ tipId: id, ...res });
      } catch (err: any) {
        results.push({ tipId: id, status: tip.status, error: err.message });
      }
    }
    return results;
  },

  /**
   * DB-02: Atomic CAS transition for Tip claiming:
   * { _id: id, status: "FUNDED" } -> { $set: { status: "CLAIMING", claimAttemptAt: new Date() } }
   * If not matched, rejects with conflict/error.
   */
  async transitionTipToClaiming(tipId: string, metadata?: { claimantXUserId?: string; claimLockId?: string }) {
    const now = new Date();
    const lockId = metadata?.claimLockId || "lock_" + crypto.randomUUID();

    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot acquire claim lock while database is offline.");
      }
    }

    if (isMongo) {
      const isObjId = mongoose.Types.ObjectId.isValid(tipId);
      const lockedTip = await Tip.findOneAndUpdate(
        {
          ...(isObjId ? { _id: new mongoose.Types.ObjectId(tipId) } : { _id: tipId }),
          status: "FUNDED",
        },
        {
          $set: {
            status: "CLAIMING",
            claimAttemptAt: now,
            payoutSubmittedAt: now,
            claimLockId: lockId,
            ...(metadata?.claimantXUserId ? { recipientXUserId: metadata.claimantXUserId } : {}),
            updatedAt: now,
          },
        },
        { new: true }
      ).lean();

      if (!lockedTip) {
        const existing = await Tip.findById(tipId).lean();
        if (!existing) {
          throw new Error("TIP_NOT_FOUND: The requested tip does not exist.");
        }
        if (existing.status === "CLAIMING") {
          throw new Error("TIP_CLAIM_IN_PROGRESS: A claim for this tip is currently being processed.");
        }
        if (existing.status === "CLAIMED" || existing.status === "SETTLED") {
          throw new Error("TIP_ALREADY_CLAIMED: This tip has already been claimed.");
        }
        throw new Error(`CONCURRENT_CLAIM_PREVENTED: Tip cannot be claimed because its current status is '${existing.status}'.`);
      }

      return lockedTip;
    }

    // In-memory store fallback
    const inMemTip = memoryStore.tips.find((t) => t._id === tipId || t.id === tipId);
    if (!inMemTip) {
      throw new Error("TIP_NOT_FOUND: The requested tip does not exist.");
    }
    if (inMemTip.status === "CLAIMING") {
      throw new Error("TIP_CLAIM_IN_PROGRESS: A claim for this tip is currently being processed.");
    }
    if (inMemTip.status === "CLAIMED" || inMemTip.status === "SETTLED") {
      throw new Error("TIP_ALREADY_CLAIMED: This tip has already been claimed.");
    }
    if (inMemTip.status !== "FUNDED") {
      throw new Error(`CONCURRENT_CLAIM_PREVENTED: Tip cannot be claimed because its current status is '${inMemTip.status}'.`);
    }

    inMemTip.status = "CLAIMING";
    inMemTip.claimAttemptAt = now;
    inMemTip.payoutSubmittedAt = now;
    inMemTip.claimLockId = lockId;
    if (metadata?.claimantXUserId) inMemTip.recipientXUserId = metadata.claimantXUserId;
    inMemTip.updatedAt = now;
    return inMemTip;
  },

  /**
   * DB-02: Atomic CAS transition for PayLink forward:
   * Atomic CAS from PAID -> FORWARD_PENDING -> SETTLED
   * (also supports confirmed SETTLING status if paidTxid is recorded)
   */
  async transitionPayLinkToForwardPending(slugOrId: string) {
    const now = new Date();
    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot transition PayLink while database is offline.");
      }
    }

    if (isMongo) {
      const isObjId = mongoose.Types.ObjectId.isValid(slugOrId);
      const lockedLink = await PaymentLink.findOneAndUpdate(
        {
          $or: [
            { slug: slugOrId },
            ...(isObjId ? [{ _id: new mongoose.Types.ObjectId(slugOrId) }] : []),
          ],
          status: { $in: ["PAID", "SETTLING"] },
          forwardTxid: { $exists: false },
        },
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardAttemptAt: now,
            updatedAt: now,
          },
        },
        { new: true }
      ).lean();

      if (!lockedLink) {
        const existing = await PaymentLink.findOne({
          $or: [{ slug: slugOrId }, ...(isObjId ? [{ _id: slugOrId }] : [])],
        }).lean();
        if (!existing) {
          throw new Error("PAYLINK_NOT_FOUND: The requested PayLink does not exist.");
        }
        if (existing.status === "FORWARD_PENDING") {
          throw new Error("FORWARD_IN_PROGRESS: Payout forward for this PayLink is already in progress.");
        }
        if (existing.status === "SETTLED" || existing.forwardTxid) {
          throw new Error("PAYLINK_ALREADY_SETTLED: PayLink payout has already settled.");
        }
        throw new Error(`CONCURRENT_FORWARD_CONFLICT: PayLink status is '${existing.status}' and cannot transition to FORWARD_PENDING.`);
      }

      return lockedLink;
    }

    // In-memory store fallback
    const inMemLink = memoryStore.paylinks.find((l) => l.slug === slugOrId || l._id === slugOrId || l.id === slugOrId);
    if (!inMemLink) {
      throw new Error("PAYLINK_NOT_FOUND: The requested PayLink does not exist.");
    }
    if (inMemLink.status === "FORWARD_PENDING") {
      throw new Error("FORWARD_IN_PROGRESS: Payout forward for this PayLink is already in progress.");
    }
    if (inMemLink.status === "SETTLED" || inMemLink.forwardTxid) {
      throw new Error("PAYLINK_ALREADY_SETTLED: PayLink payout has already settled.");
    }
    if (inMemLink.status !== "PAID" && inMemLink.status !== "SETTLING") {
      throw new Error(`CONCURRENT_FORWARD_CONFLICT: PayLink status is '${inMemLink.status}' and cannot transition to FORWARD_PENDING.`);
    }

    inMemLink.status = "FORWARD_PENDING";
    inMemLink.forwardAttemptAt = now;
    inMemLink.updatedAt = now;
    return inMemLink;
  },

  /**
   * DB-02: Atomic CAS transition for PaymentRequest forward:
   * Atomic CAS from FULFILLED -> FORWARD_PENDING -> SETTLED
   * (also supports confirmed SETTLING or PAID status)
   */
  async transitionRequestToForwardPending(id: string) {
    const now = new Date();
    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot transition PaymentRequest while database is offline.");
      }
    }

    if (isMongo) {
      const isObjId = mongoose.Types.ObjectId.isValid(id);
      const filter: any = {
        ...(isObjId ? { _id: new mongoose.Types.ObjectId(id) } : { _id: id }),
        status: { $in: ["FULFILLED", "SETTLING", "PAID"] },
        forwardTxid: { $exists: false },
      };

      const lockedReq = await PaymentRequest.findOneAndUpdate(
        filter,
        {
          $set: {
            status: "FORWARD_PENDING",
            forwardAttemptAt: now,
            updatedAt: now,
          },
        },
        { new: true }
      ).lean();

      if (!lockedReq) {
        const existing = await PaymentRequest.findById(id).lean();
        if (!existing) {
          throw new Error("REQUEST_NOT_FOUND: The requested payment request does not exist.");
        }
        if (existing.status === "FORWARD_PENDING") {
          throw new Error("FORWARD_IN_PROGRESS: Payout forward for this request is already in progress.");
        }
        if (existing.status === "SETTLED" || existing.forwardTxid) {
          throw new Error("REQUEST_ALREADY_SETTLED: Payment request payout has already settled.");
        }
        throw new Error(`CONCURRENT_FORWARD_CONFLICT: Payment request status is '${existing.status}' and cannot transition to FORWARD_PENDING.`);
      }

      return lockedReq;
    }

    // In-memory store fallback
    const inMemReq = memoryStore.requests.find((r) => r._id === id || r.id === id);
    if (!inMemReq) {
      throw new Error("REQUEST_NOT_FOUND: The requested payment request does not exist.");
    }
    if (inMemReq.status === "FORWARD_PENDING") {
      throw new Error("FORWARD_IN_PROGRESS: Payout forward for this request is already in progress.");
    }
    if (inMemReq.status === "SETTLED" || inMemReq.forwardTxid) {
      throw new Error("REQUEST_ALREADY_SETTLED: Payment request payout has already settled.");
    }
    if (inMemReq.status !== "FULFILLED" && inMemReq.status !== "SETTLING" && inMemReq.status !== "PAID") {
      throw new Error(`CONCURRENT_FORWARD_CONFLICT: Payment request status is '${inMemReq.status}' and cannot transition to FORWARD_PENDING.`);
    }

    inMemReq.status = "FORWARD_PENDING";
    inMemReq.forwardAttemptAt = now;
    inMemReq.updatedAt = now;
    return inMemReq;
  },

  /**
   * DB-03: Settlement finalization helper finalizeSettlement(itemId, type, txid):
   * Atomically sets status: "SETTLED", records timestamps, clears errors, stores genuine txid.
   */
  async finalizeSettlement(
    itemId: string,
    type: "tip" | "paylink" | "request",
    txid: string,
    metadata?: { destinationAddress?: string; claimantXUserId?: string }
  ) {
    const cleanTxid = txid?.trim();
    if (!cleanTxid || cleanTxid === "pending_broadcast") {
      throw new Error("INVALID_TXID: A valid 64-character hexadecimal transaction ID is required for final settlement.");
    }

    const validHashPattern = IS_PRODUCTION
      ? /^[0-9a-fA-F]{64}$/
      : /^([0-9a-fA-F]{64}|opid-[a-zA-Z0-9_-]+|(sim_tx_|valid_test_|test_|payout_txid_|forward_txid_|mined_claim_txid_)[a-zA-Z0-9_-]+)$/;
    if (!validHashPattern.test(cleanTxid)) {
      throw new Error("INVALID_TXID_FORMAT: Transaction ID does not conform to hex transaction format.");
    }

    const now = new Date();

    // Prevent duplicate reuse across items
    const alreadyUsed = await isTxidAlreadyUsed(cleanTxid, itemId);
    if (alreadyUsed) {
      throw new Error("DUPLICATE_TXID_REUSE: This transaction hash has already settled another payment or tip.");
    }

    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot finalize settlement while database is offline.");
      }
    }

    if (type === "tip") {
      if (isMongo) {
        const isObjId = mongoose.Types.ObjectId.isValid(itemId);
        const updated = await Tip.findOneAndUpdate(
          {
            ...(isObjId ? { _id: new mongoose.Types.ObjectId(itemId) } : { _id: itemId }),
            status: { $in: ["CLAIMING", "PENDING_VERIFICATION", "FUNDED"] },
          },
          {
            $set: {
              status: "SETTLED",
              claimTxid: cleanTxid,
              claimedAt: now,
              payoutSubmittedAt: now,
              payoutError: undefined,
              claimLockId: undefined,
              payoutOpid: undefined,
              ...(metadata?.destinationAddress ? { recipientShieldedAddress: metadata.destinationAddress } : {}),
              ...(metadata?.claimantXUserId ? { recipientXUserId: metadata.claimantXUserId } : {}),
              updatedAt: now,
            },
          },
          { new: true }
        ).lean();

        if (!updated) {
          const existing = await Tip.findById(itemId).lean();
          if (existing?.status === "SETTLED" || existing?.status === "CLAIMED") {
            return existing;
          }
          throw new Error("TIP_FINALIZATION_FAILED: Tip is not in a valid state for settlement.");
        }

        memoryStore.usedTxids.add(cleanTxid);
        return updated;
      } else {
        const inMem = memoryStore.tips.find((t) => t._id === itemId || t.id === itemId);
        if (!inMem) throw new Error("TIP_NOT_FOUND");
        if (inMem.status === "SETTLED" || inMem.status === "CLAIMED") return inMem;

        inMem.status = "SETTLED";
        inMem.claimTxid = cleanTxid;
        inMem.claimedAt = now;
        inMem.payoutSubmittedAt = now;
        inMem.payoutError = undefined;
        inMem.claimLockId = undefined;
        inMem.payoutOpid = undefined;
        if (metadata?.destinationAddress) inMem.recipientShieldedAddress = metadata.destinationAddress;
        if (metadata?.claimantXUserId) inMem.recipientXUserId = metadata.claimantXUserId;
        inMem.updatedAt = now;

        memoryStore.usedTxids.add(cleanTxid);
        return inMem;
      }
    } else if (type === "paylink") {
      if (isMongo) {
        const isObjId = mongoose.Types.ObjectId.isValid(itemId);
        const updated = await PaymentLink.findOneAndUpdate(
          {
            $or: [
              { slug: itemId },
              ...(isObjId ? [{ _id: new mongoose.Types.ObjectId(itemId) }] : []),
            ],
            status: { $in: ["FORWARD_PENDING", "PAID", "SETTLING"] },
          },
          {
            $set: {
              status: "SETTLED",
              forwardTxid: cleanTxid,
              paidAt: now,
              updatedAt: now,
            },
            $unset: {
              forwardOpid: 1,
              payoutError: 1,
            },
          },
          { new: true }
        ).lean();

        if (!updated) {
          const existing = await PaymentLink.findOne({
            $or: [{ slug: itemId }, ...(isObjId ? [{ _id: itemId }] : [])],
          }).lean();
          if (existing?.status === "SETTLED" || (existing?.status === "PAID" && existing?.forwardTxid)) {
            return existing;
          }
          throw new Error("PAYLINK_FINALIZATION_FAILED: PayLink is not in a valid state for settlement.");
        }

        memoryStore.usedTxids.add(cleanTxid);
        return updated;
      } else {
        const inMem = memoryStore.paylinks.find((l) => l.slug === itemId || l._id === itemId || l.id === itemId);
        if (!inMem) throw new Error("PAYLINK_NOT_FOUND");
        if (inMem.status === "SETTLED" || (inMem.status === "PAID" && inMem.forwardTxid)) return inMem;

        inMem.status = "SETTLED";
        inMem.forwardTxid = cleanTxid;
        inMem.paidAt = inMem.paidAt || now;
        inMem.forwardOpid = undefined;
        inMem.payoutError = undefined;
        inMem.updatedAt = now;

        memoryStore.usedTxids.add(cleanTxid);
        return inMem;
      }
    } else if (type === "request") {
      if (isMongo) {
        const isObjId = mongoose.Types.ObjectId.isValid(itemId);
        const updated = await PaymentRequest.findOneAndUpdate(
          {
            ...(isObjId ? { _id: new mongoose.Types.ObjectId(itemId) } : { _id: itemId }),
            status: { $in: ["FORWARD_PENDING", "FULFILLED", "SETTLING", "PAID"] },
          },
          {
            $set: {
              status: "SETTLED",
              forwardTxid: cleanTxid,
              paidAt: now,
              updatedAt: now,
            },
            $unset: {
              forwardOpid: 1,
              payoutError: 1,
            },
          },
          { new: true }
        ).lean();

        if (!updated) {
          const existing = await PaymentRequest.findById(itemId).lean();
          if (existing?.status === "SETTLED" || (existing?.status === "FULFILLED" && existing?.forwardTxid)) {
            return existing;
          }
          throw new Error("REQUEST_FINALIZATION_FAILED: Payment request is not in a valid state for settlement.");
        }

        memoryStore.usedTxids.add(cleanTxid);
        return updated;
      } else {
        const inMem = memoryStore.requests.find((r) => r._id === itemId || r.id === itemId);
        if (!inMem) throw new Error("REQUEST_NOT_FOUND");
        if (inMem.status === "SETTLED" || (inMem.status === "FULFILLED" && inMem.forwardTxid)) return inMem;

        inMem.status = "SETTLED";
        inMem.forwardTxid = cleanTxid;
        inMem.paidAt = inMem.paidAt || now;
        inMem.forwardOpid = undefined;
        inMem.payoutError = undefined;
        inMem.updatedAt = now;

        memoryStore.usedTxids.add(cleanTxid);
        return inMem;
      }
    }

    throw new Error(`UNKNOWN_ITEM_TYPE: Unsupported item type '${type}' for settlement finalization.`);
  },

  /**
   * DB-04: Auto-recovery sweeper for abandoned / orphaned settlement locks.
   * Checks for items stuck in CLAIMING or FORWARD_PENDING older than 5 minutes (300 seconds),
   * and safely reverts them to FUNDED / PAID / FULFILLED so users or workers can retry.
   */
  async recoverOrphanedSettlements(timeoutMs: number = 5 * 60 * 1000) {
    const thresholdDate = new Date(Date.now() - timeoutMs);
    let recoveredTips = 0;
    let recoveredPaylinks = 0;
    let recoveredRequests = 0;

    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot run settlement auto-recovery while database is offline.");
      }
    }

    if (isMongo) {
      // 1. Recover Tips stuck in CLAIMING without active broadcast opid or txid
      const tipRes = await Tip.updateMany(
        {
          status: "CLAIMING",
          payoutOpid: { $exists: false },
          claimTxid: { $exists: false },
          $or: [
            { claimAttemptAt: { $lt: thresholdDate } },
            { payoutSubmittedAt: { $lt: thresholdDate } },
            { updatedAt: { $lt: thresholdDate } },
          ],
        },
        {
          $set: {
            status: "FUNDED",
            claimLockId: undefined,
            payoutError: "Claim attempt timed out (auto-recovered)",
            updatedAt: new Date(),
          },
        }
      );
      recoveredTips = tipRes.modifiedCount;

      // 2. Recover PayLinks stuck in FORWARD_PENDING without forwardTxid or forwardOpid
      const paylinkRes = await PaymentLink.updateMany(
        {
          status: "FORWARD_PENDING",
          forwardTxid: { $exists: false },
          forwardOpid: { $exists: false },
          $or: [
            { forwardAttemptAt: { $lt: thresholdDate } },
            { updatedAt: { $lt: thresholdDate } },
          ],
        },
        {
          $set: {
            status: "PAID",
            payoutError: "Forward payout attempt timed out (auto-recovered)",
            updatedAt: new Date(),
          },
        }
      );
      recoveredPaylinks = paylinkRes.modifiedCount;

      // 3. Recover PaymentRequests stuck in FORWARD_PENDING without forwardTxid or forwardOpid
      const reqRes = await PaymentRequest.updateMany(
        {
          status: "FORWARD_PENDING",
          forwardTxid: { $exists: false },
          forwardOpid: { $exists: false },
          $or: [
            { forwardAttemptAt: { $lt: thresholdDate } },
            { updatedAt: { $lt: thresholdDate } },
          ],
        },
        {
          $set: {
            status: "FULFILLED",
            payoutError: "Forward payout attempt timed out (auto-recovered)",
            updatedAt: new Date(),
          },
        }
      );
      recoveredRequests = reqRes.modifiedCount;
    }

    // Also sweep in-memory store for unit test / dev environments
    const now = Date.now();
    memoryStore.tips.forEach((t) => {
      if (t.status === "CLAIMING" && !t.payoutOpid && !t.claimTxid) {
        const lockedTime = new Date(t.claimAttemptAt || t.payoutSubmittedAt || t.updatedAt || t.createdAt || now).getTime();
        if (now - lockedTime >= timeoutMs) {
          t.status = "FUNDED";
          t.claimLockId = undefined;
          t.payoutError = "Claim attempt timed out (auto-recovered)";
          t.updatedAt = new Date();
          recoveredTips++;
        }
      }
    });

    memoryStore.paylinks.forEach((l) => {
      if (l.status === "FORWARD_PENDING" && !l.forwardTxid && !l.forwardOpid) {
        const lockedTime = new Date(l.forwardAttemptAt || l.updatedAt || l.createdAt || now).getTime();
        if (now - lockedTime >= timeoutMs) {
          l.status = "PAID";
          l.payoutError = "Forward payout attempt timed out (auto-recovered)";
          l.updatedAt = new Date();
          recoveredPaylinks++;
        }
      }
    });

    memoryStore.requests.forEach((r) => {
      if (r.status === "FORWARD_PENDING" && !r.forwardTxid && !r.forwardOpid) {
        const lockedTime = new Date(r.forwardAttemptAt || r.updatedAt || r.createdAt || now).getTime();
        if (now - lockedTime >= timeoutMs) {
          r.status = "FULFILLED";
          r.payoutError = "Forward payout attempt timed out (auto-recovered)";
          r.updatedAt = new Date();
          recoveredRequests++;
        }
      }
    });

    return {
      recoveredTips,
      recoveredPaylinks,
      recoveredRequests,
      totalRecovered: recoveredTips + recoveredPaylinks + recoveredRequests,
    };
  },

  // --- PAYMENT REQUESTS ---
  async getRequests(username?: string) {
    try {
      await connectToDatabase();
      const filter: any = {};
      if (username) {
        const clean = username.replace("@", "").trim();
        const handleRegex = new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
        filter.$or = [
          { requesterUsernameSnapshot: handleRegex },
          { targetUsernameSnapshot: handleRegex },
        ];
      }
      const requests = await PaymentRequest.find(filter).sort({ createdAt: -1 }).limit(50).lean();
      return requests || [];
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving payment requests.");
      }
    }
    if (IS_PRODUCTION) return [];
    if (username) {
      const clean = username.replace("@", "").trim().toLowerCase();
      return memoryStore.requests.filter(
        (r) =>
          r.requesterUsernameSnapshot?.toLowerCase() === clean ||
          r.targetUsernameSnapshot?.toLowerCase() === clean
      );
    }
    return memoryStore.requests;
  },

  async getRequestById(id: string) {
    try {
      await connectToDatabase();
      const req = await PaymentRequest.findById(id).lean();
      if (req) return req;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving request.");
      }
    }

    if (IS_PRODUCTION) return null;
    return memoryStore.requests.find((r) => r._id === id || r.id === id) || null;
  },

  /**
   * Unified Transparent Escrow Architecture for Payment Requests:
   * Deterministically derives a unique transparent escrow address per request:
   * childKey = HMAC-SHA256(ESCROW_PLATFORM_TRANSPARENT_KEY, "veilx:escrow:" + requestId)
   */
  async createRequest(params: {
    requesterUserId?: string;
    requesterUsername: string;
    targetXUserId?: string;
    targetUsername: string;
    amountZec: number;
    memo?: string;
    recipientShieldedUa: string;
  }) {
    if (typeof params.amountZec !== "number" || isNaN(params.amountZec) || !isFinite(params.amountZec) || params.amountZec <= 0.0001) {
      throw new Error("INVALID_AMOUNT: Amount must be a positive number greater than the 0.0001 ZEC network miner fee.");
    }

    if (!validateZcashAddress(params.recipientShieldedUa)) {
      throw new Error("INVALID_RECIPIENT_ADDRESS: Destination address is not a valid Zcash address.");
    }

    const reqId = new mongoose.Types.ObjectId().toString();
    const { address: transparentEscrow } = deriveTipEscrowKeypair(reqId, ACTIVE_NETWORK);

    const payload = {
      _id: reqId,
      requesterUserId: params.requesterUserId,
      requesterUsernameSnapshot: params.requesterUsername.replace("@", "").trim(),
      targetXUserId: params.targetXUserId || `mock_${params.targetUsername.replace("@", "").trim()}`,
      targetUsernameSnapshot: params.targetUsername.replace("@", "").trim(),
      amountZec: params.amountZec,
      memo: params.memo,
      recipientShieldedUa: params.recipientShieldedUa,
      escrowDepositAddress: transparentEscrow,
      transparentDepositAddress: transparentEscrow,
      transparentEscrowAddress: transparentEscrow,
      status: "PENDING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await connectToDatabase();
      const created = await PaymentRequest.create(payload);
      return created.toObject();
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error: failed to persist payment request.");
      }
      const inMem = {
        id: reqId,
        ...payload,
      };
      memoryStore.requests.unshift(inMem);
      return inMem;
    }
  },

  /**
   * Settles a payment request after verifying on-chain evidence and uniqueness
   */
  async settleRequest(params: { id: string; paidTxid: string; payerUsername?: string }) {
    const { id, paidTxid } = params;
    const cleanTxid = paidTxid?.trim();

    if (!cleanTxid) {
      throw new Error("INVALID_TXID: A valid transaction hash is required to settle payment.");
    }

    // 1. Get request to check expected parameters
    const request = await this.getRequestById(id);
    if (!request) throw new Error("REQUEST_NOT_FOUND");
    if (request.status === "FULFILLED" || request.forwardTxid) return request; // Idempotent
    if (request.status !== "PENDING" && request.status !== "SETTLING") {
      throw new Error(`REQUEST_CANNOT_BE_SETTLED: Current status is '${request.status}'`);
    }

    if (params.payerUsername && request.targetUsernameSnapshot) {
      const cleanPayer = params.payerUsername.replace("@", "").toLowerCase();
      const cleanTarget = request.targetUsernameSnapshot.toLowerCase();
      if (cleanPayer !== cleanTarget) {
        throw new Error("UNAUTHORIZED_SETTLER: Only the designated recipient can settle this payment request.");
      }
    }

    // 2. Uniqueness check: reject if txid was already used for another invoice
    const alreadyUsed = await isTxidAlreadyUsed(cleanTxid, id);
    if (alreadyUsed) {
      throw new Error("DUPLICATE_TXID_REUSE: This transaction ID has already settled another invoice.");
    }

    const expectedDepositAddr = request.escrowDepositAddress || request.transparentDepositAddress;
    if (!expectedDepositAddr) {
      throw new Error("INVALID_ESCROW_ADDRESS: Payment request does not have an escrow deposit address.");
    }

    // 3. Server-Side On-Chain Verification (allow 0-conf mempool detection)
    const verification = await zallet.verifyPaymentTransaction({
      txid: cleanTxid,
      expectedAddress: expectedDepositAddr,
      expectedAmountZec: request.amountZec,
      minConfirmations: 0,
    });

    if (!verification.verified) {
      throw new Error(`PAYMENT_VERIFICATION_FAILED: ${verification.reason || "Transaction could not be verified on-chain."}`);
    }

    // 4. ATOMIC LOCK: Transition status to SETTLING with paidTxid
    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error: cannot settle request while database is offline.");
      }
    }

    let lockedRequest: any;
    if (isMongo) {
      lockedRequest = await PaymentRequest.findOneAndUpdate(
        { _id: id, status: { $in: ["PENDING", "SETTLING"] } },
        { $set: { status: "SETTLING", paidTxid: cleanTxid, paidAt: request.paidAt || new Date() } },
        { new: true }
      ).lean();

      if (!lockedRequest) {
        const existing = await PaymentRequest.findById(id).lean();
        if (existing?.status === "FULFILLED" || existing?.status === "FORWARD_PENDING") return existing;
        throw new Error("CONCURRENT_SETTLEMENT_CONFLICT: Request is currently being settled by another worker.");
      }
      memoryStore.usedTxids.add(cleanTxid);
    } else {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_ERROR: Could not settle payment request in primary database.");
      }
      const inMem = memoryStore.requests.find((r) => r._id === id || r.id === id);
      if (!inMem) throw new Error("REQUEST_NOT_FOUND");
      if (inMem.status !== "PENDING" && inMem.status !== "SETTLING") {
        if (inMem.status === "FULFILLED" || inMem.status === "FORWARD_PENDING") return inMem;
        throw new Error("CONCURRENT_SETTLEMENT_CONFLICT");
      }
      inMem.status = "SETTLING";
      inMem.paidTxid = cleanTxid;
      inMem.paidAt = inMem.paidAt || new Date();
      lockedRequest = inMem;
      memoryStore.usedTxids.add(cleanTxid);
    }

    return lockedRequest;
  },

  // --- PAYMENT LINKS ---
  async getPayLinks(username?: string) {
    try {
      await connectToDatabase();
      const filter: any = {};
      if (username) {
        const clean = username.replace("@", "").trim();
        filter.creatorUsernameSnapshot = new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
      }
      const links = await PaymentLink.find(filter).sort({ createdAt: -1 }).limit(50).lean();
      return links || [];
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving PayLinks.");
      }
    }
    if (IS_PRODUCTION) return [];
    if (username) {
      const clean = username.replace("@", "").trim().toLowerCase();
      return memoryStore.paylinks.filter(
        (l) => l.creatorUsernameSnapshot?.toLowerCase() === clean
      );
    }
    return memoryStore.paylinks;
  },

  async getPayLinkBySlug(slug: string) {
    try {
      await connectToDatabase();
      const link = await PaymentLink.findOne({ slug }).lean();
      if (link) return link;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error while retrieving PayLink.");
      }
    }
    if (IS_PRODUCTION) return null;
    return memoryStore.paylinks.find((l) => l.slug === slug) || null;
  },

  /**
   * Unified Transparent Escrow Architecture for PayLinks:
   * Deterministically derives a unique transparent escrow address per PayLink slug:
   * childKey = HMAC-SHA256(ESCROW_PLATFORM_TRANSPARENT_KEY, "veilx:escrow:" + slug)
   */
  async createPayLink(params: {
    creatorUserId?: string;
    creatorUsername: string;
    title: string;
    amountZec: number;
    recipientShieldedUa: string;
  }) {
    if (typeof params.amountZec !== "number" || isNaN(params.amountZec) || !isFinite(params.amountZec) || params.amountZec <= 0.0001) {
      throw new Error("INVALID_AMOUNT: Amount must be a positive number greater than the 0.0001 ZEC network miner fee.");
    }

    if (!validateZcashAddress(params.recipientShieldedUa)) {
      throw new Error("INVALID_RECIPIENT_ADDRESS: Destination address is not a valid Zcash address.");
    }

    const slug = `inv_${crypto.randomBytes(4).toString("hex")}`;
    const { address: transparentEscrow } = deriveTipEscrowKeypair(slug, ACTIVE_NETWORK);

    const payload = {
      creatorUserId: params.creatorUserId,
      creatorUsernameSnapshot: params.creatorUsername.replace("@", "").trim(),
      slug,
      title: params.title,
      amountZec: params.amountZec,
      recipientShieldedUa: params.recipientShieldedUa,
      escrowDepositAddress: transparentEscrow,
      transparentDepositAddress: transparentEscrow,
      transparentEscrowAddress: transparentEscrow,
      status: "UNPAID" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await connectToDatabase();
      const created = await PaymentLink.create(payload);
      return created.toObject();
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error: failed to persist PayLink.");
      }
      const inMem = {
        _id: `link_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        id: `link_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        ...payload,
      };
      memoryStore.paylinks.unshift(inMem);
      return inMem;
    }
  },

  /**
   * Settles a PayLink invoice after verifying on-chain evidence and uniqueness
   */
  async settlePayLink(params: { slug: string; paidTxid: string; payerUsername?: string }) {
    const { slug, paidTxid } = params;
    const cleanTxid = paidTxid?.trim();

    if (!cleanTxid) {
      throw new Error("INVALID_TXID: A valid transaction hash is required to settle invoice.");
    }

    // 1. Get paylink
    const link = await this.getPayLinkBySlug(slug);
    if (!link) throw new Error("PAYLINK_NOT_FOUND");
    if (link.status === "PAID" || link.forwardTxid) return link; // Idempotent
    if (link.status !== "UNPAID" && link.status !== "SETTLING") {
      throw new Error(`PAYLINK_CANNOT_BE_SETTLED: Current status is '${link.status}'`);
    }

    // 2. Uniqueness check: reject if txid was already used for another invoice
    const alreadyUsed = await isTxidAlreadyUsed(cleanTxid, slug);
    if (alreadyUsed) {
      throw new Error("DUPLICATE_TXID_REUSE: This transaction ID has already settled another invoice.");
    }

    const expectedDepositAddr = link.escrowDepositAddress || link.transparentDepositAddress;
    if (!expectedDepositAddr) {
      throw new Error("INVALID_ESCROW_ADDRESS: Payment link does not have an escrow deposit address.");
    }

    // 3. Server-Side On-Chain Verification (allow 0-conf mempool detection)
    const verification = await zallet.verifyPaymentTransaction({
      txid: cleanTxid,
      expectedAddress: expectedDepositAddr,
      expectedAmountZec: link.amountZec,
      minConfirmations: 0,
    });

    if (!verification.verified) {
      throw new Error(`PAYMENT_VERIFICATION_FAILED: ${verification.reason || "Transaction could not be verified on-chain."}`);
    }

    // 4. ATOMIC LOCK: Transition status to SETTLING with paidTxid
    let isMongo = false;
    try {
      await connectToDatabase();
      isMongo = true;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database connection error: cannot settle invoice while database is offline.");
      }
    }

    let lockedLink: any;
    if (isMongo) {
      lockedLink = await PaymentLink.findOneAndUpdate(
        { slug, status: { $in: ["UNPAID", "SETTLING"] } },
        { $set: { status: "SETTLING", paidTxid: cleanTxid, paidAt: link.paidAt || new Date() } },
        { new: true }
      ).lean();

      if (!lockedLink) {
        const existing = await PaymentLink.findOne({ slug }).lean();
        if (existing?.status === "PAID" || existing?.status === "FORWARD_PENDING") return existing;
        throw new Error("CONCURRENT_SETTLEMENT_CONFLICT: PayLink is currently being settled by another worker.");
      }
      memoryStore.usedTxids.add(cleanTxid);
    } else {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_ERROR: Could not settle PayLink invoice in primary database.");
      }
      const inMem = memoryStore.paylinks.find((l) => l.slug === slug);
      if (!inMem) throw new Error("PAYLINK_NOT_FOUND");
      if (inMem.status !== "UNPAID" && inMem.status !== "SETTLING") {
        if (inMem.status === "PAID" || inMem.status === "FORWARD_PENDING") return inMem;
        throw new Error("CONCURRENT_SETTLEMENT_CONFLICT");
      }
      inMem.status = "SETTLING";
      inMem.paidTxid = cleanTxid;
      inMem.paidAt = inMem.paidAt || new Date();
      lockedLink = inMem;
      memoryStore.usedTxids.add(cleanTxid);
    }

    return lockedLink;
  },

  async promotePayLinkToPaid(slug: string, paidTxid?: string) {
    try {
      await connectToDatabase();
      const updateData: any = { status: "PAID", updatedAt: new Date() };
      if (paidTxid) updateData.paidTxid = paidTxid.trim().toLowerCase();
      const updated = await PaymentLink.findOneAndUpdate(
        { slug },
        { $set: updateData },
        { new: true }
      ).lean();
      if (updated) {
        if (paidTxid) memoryStore.usedTxids.add(paidTxid.trim().toLowerCase());
        return updated;
      }
    } catch (e) {
      if (IS_PRODUCTION) console.warn("[dbService] promotePayLinkToPaid warning:", e);
    }

    const inMem = memoryStore.paylinks.find((l) => l.slug === slug);
    if (inMem) {
      inMem.status = "PAID";
      inMem.updatedAt = new Date();
      if (paidTxid) inMem.paidTxid = paidTxid.trim().toLowerCase();
      return inMem;
    }
    return null;
  },

  async promoteRequestToFulfilled(requestId: string, paidTxid?: string) {
    try {
      await connectToDatabase();
      const updateData: any = { status: "FULFILLED", updatedAt: new Date() };
      if (paidTxid) updateData.paidTxid = paidTxid.trim().toLowerCase();
      const updated = await PaymentRequest.findByIdAndUpdate(
        requestId,
        { $set: updateData },
        { new: true }
      ).lean();
      if (updated) {
        if (paidTxid) memoryStore.usedTxids.add(paidTxid.trim().toLowerCase());
        return updated;
      }
    } catch (e) {
      if (IS_PRODUCTION) console.warn("[dbService] promoteRequestToFulfilled warning:", e);
    }

    const inMem = memoryStore.requests.find((r) => r._id === requestId || r.id === requestId);
    if (inMem) {
      inMem.status = "FULFILLED";
      inMem.updatedAt = new Date();
      if (paidTxid) inMem.paidTxid = paidTxid.trim().toLowerCase();
      return inMem;
    }
    return null;
  },

  /**
   * Expire tips that have exceeded the 30-day claim period.
   * Under V1 policy:
   * 1. No automatic refund is made.
   * 2. Status transitions atomically from FUNDED -> EXPIRED.
   * 3. Idempotent and concurrency-safe against ongoing claims.
   */
  async expireOldTips(): Promise<{ expiredCount: number }> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const now = new Date();
    let expiredCount = 0;

    try {
      await connectToDatabase();
      const res = await Tip.updateMany(
        {
          status: "FUNDED",
          $or: [
            { createdAt: { $lte: thirtyDaysAgo } },
            { expiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: "EXPIRED",
            expiredAt: now,
            updatedAt: now,
          },
        }
      );
      expiredCount = res.modifiedCount;
      return { expiredCount };
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database error while expiring old tips.");
      }
    }

    memoryStore.tips.forEach((t) => {
      if (t.status === "FUNDED") {
        const isPastExpiry =
          (t.expiresAt && new Date(t.expiresAt) <= now) ||
          (t.createdAt && new Date(t.createdAt) <= thirtyDaysAgo);
        if (isPastExpiry) {
          t.status = "EXPIRED";
          t.expiredAt = now;
          expiredCount++;
        }
      }
    });

    return { expiredCount };
  },

  /**
   * Rejects/cancels a payment request.
   * Enforces that only the target recipient or requester can cancel the request.
   */
  async rejectRequest(params: { id: string; userId?: string; userXUserId?: string; userUsername?: string }) {
    const { id, userId, userXUserId, userUsername } = params;
    const request = await this.getRequestById(id);
    if (!request) throw new Error("REQUEST_NOT_FOUND");
    if (request.status === "CANCELLED") return request;
    if (request.status !== "PENDING") {
      throw new Error(`REQUEST_CANNOT_BE_REJECTED: Current status is '${request.status}'`);
    }

    const cleanUser = userUsername?.replace("@", "").toLowerCase();
    const cleanTarget = request.targetUsernameSnapshot?.toLowerCase();
    const cleanRequester = request.requesterUsernameSnapshot?.toLowerCase();

    const isRequesterById = Boolean(
      userId && request.requesterUserId && userId === request.requesterUserId.toString()
    );
    const isTargetById = Boolean(
      userXUserId &&
        request.targetXUserId &&
        !request.targetXUserId.startsWith("mock_") &&
        userXUserId === request.targetXUserId
    );

    const isAuthorized =
      isRequesterById ||
      isTargetById ||
      Boolean(cleanUser && (cleanUser === cleanTarget || cleanUser === cleanRequester));

    if (!isAuthorized) {
      throw new Error("UNAUTHORIZED: Only the target recipient or requester can reject this payment request.");
    }

    const isTarget =
      isTargetById ||
      Boolean(cleanUser && cleanUser === cleanTarget && !isRequesterById && cleanUser !== cleanRequester);
    const cancelledByRole: "target" | "requester" = isTarget ? "target" : "requester";
    const cancelledByUsername = cleanUser || userUsername || (isTarget ? request.targetUsernameSnapshot : request.requesterUsernameSnapshot);

    try {
      await connectToDatabase();
      const updated = await PaymentRequest.findByIdAndUpdate(
        id,
        {
          $set: {
            status: "CANCELLED",
            cancelledByRole,
            cancelledByUsername,
            updatedAt: new Date(),
          },
        },
        { new: true }
      ).lean();
      if (updated) return updated;
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("Database error while rejecting request.");
      }
    }

    const inMem = memoryStore.requests.find((r) => r._id === id || r.id === id);
    if (inMem) {
      inMem.status = "CANCELLED";
      inMem.cancelledByRole = cancelledByRole;
      inMem.cancelledByUsername = cancelledByUsername;
      inMem.updatedAt = new Date();
      return inMem;
    }
    throw new Error("REQUEST_NOT_FOUND");
  },

  /**
   * Finalizes an invoice forward after on-chain dispatch/verification
   */
  async finalizePayLinkForward(slug: string, forwardTxid: string) {
    try {
      await connectToDatabase();
      const updated = await PaymentLink.findOneAndUpdate(
        { slug },
        {
          $set: {
            status: "PAID",
            forwardTxid,
            updatedAt: new Date(),
          },
          $unset: {
            forwardOpid: 1,
            payoutError: 1,
          },
        },
        { new: true }
      ).lean();
      if (updated) return updated;
    } catch (e) {
      if (IS_PRODUCTION) throw e;
    }
    const inMem = memoryStore.paylinks.find((l) => l.slug === slug);
    if (inMem) {
      inMem.status = "PAID";
      inMem.forwardTxid = forwardTxid;
      inMem.forwardOpid = undefined;
      inMem.payoutError = undefined;
      return inMem;
    }
    throw new Error("PAYLINK_NOT_FOUND");
  },

  /**
   * Finalizes a payment request forward after on-chain dispatch/verification
   */
  async finalizeRequestForward(id: string, forwardTxid: string) {
    try {
      await connectToDatabase();
      const updated = await PaymentRequest.findByIdAndUpdate(
        id,
        {
          $set: {
            status: "FULFILLED",
            forwardTxid,
            updatedAt: new Date(),
          },
          $unset: {
            forwardOpid: 1,
            payoutError: 1,
          },
        },
        { new: true }
      ).lean();
      if (updated) return updated;
    } catch (e) {
      if (IS_PRODUCTION) throw e;
    }
    const inMem = memoryStore.requests.find((r) => r._id === id || r.id === id);
    if (inMem) {
      inMem.status = "FULFILLED";
      inMem.forwardTxid = forwardTxid;
      inMem.forwardOpid = undefined;
      inMem.payoutError = undefined;
      return inMem;
    }
    throw new Error("REQUEST_NOT_FOUND");
  },

  /**
   * Manual or background retry for PayLink invoice payout forwarding.
   * Disburses payout directly from the unique deterministic escrow address derived for this slug.
   */
  async retryForwardPayLink(slug: string, requestedByUsername?: string, customRecipientAddress?: string) {
    const link = await this.getPayLinkBySlug(slug);
    if (!link) throw new Error("PAYLINK_NOT_FOUND");

    if (requestedByUsername) {
      const cleanUser = requestedByUsername.replace("@", "").toLowerCase();
      const cleanCreator = (link.creatorUsernameSnapshot || "").toLowerCase();
      if (cleanUser !== cleanCreator) {
        throw new Error("UNAUTHORIZED: Only the invoice creator can trigger payout retries.");
      }
    }

    if (link.status === "PAID" && link.forwardTxid) {
      return { success: true, message: "Invoice payout already settled.", forwardTxid: link.forwardTxid, link };
    }

    if (!["FORWARD_PENDING", "SETTLING", "PAID"].includes(link.status)) {
      throw new Error(`CANNOT_RETRY_PAYOUT: Invoice status is '${link.status}' (expected 'FORWARD_PENDING', 'SETTLING', or 'PAID').`);
    }

    // Acquire atomic forward lock to prevent concurrent double-payouts
    try {
      await connectToDatabase();
      const lockCutoff = new Date(Date.now() - 60 * 1000);
      const locked = await PaymentLink.findOneAndUpdate(
        {
          slug,
          status: { $in: ["FORWARD_PENDING", "SETTLING", "PAID"] },
          forwardTxid: { $exists: false },
          $or: [{ forwardAttemptAt: { $exists: false } }, { forwardAttemptAt: null }, { forwardAttemptAt: { $lt: lockCutoff } }],
        },
        { $set: { forwardAttemptAt: new Date() } },
        { new: true }
      ).lean();
      if (!locked) {
        throw new Error("PAYOUT_IN_PROGRESS: Another forward attempt is already running or completed.");
      }
    } catch (lockErr: any) {
      if (lockErr?.message?.includes("PAYOUT_IN_PROGRESS")) throw lockErr;
      if (IS_PRODUCTION) throw new Error("Database lock error during PayLink forward.");
    }

    // 1. If opid is present, poll it first
    if (link.forwardOpid) {
      try {
        const opStatus = await zallet.pollOperationStatus(link.forwardOpid, 1, 0);
        if (opStatus.status === "success" && opStatus.txid) {
          const updated = await this.finalizePayLinkForward(slug, opStatus.txid);
          return { success: true, status: "PAID", forwardTxid: opStatus.txid, link: updated };
        }
      } catch (e) {
        // Continue to fresh attempt if op failed or expired
      }
    }

    // 2. Verify that the payer's transaction has at least 1 confirmation
    const paylinkKey = deriveTipEscrowKeypair(slug, ACTIVE_NETWORK);
    const escrowAddr = link.escrowDepositAddress || link.transparentDepositAddress || paylinkKey.address;

    let payableAmountZec = link.amountZec;
    if ((link.status === "SETTLING" || link.status === "PAID") && link.paidTxid) {
      const verification = await zallet.verifyPaymentTransaction({
        txid: link.paidTxid,
        expectedAddress: escrowAddr,
        expectedAmountZec: link.amountZec,
        minConfirmations: 1,
      });
      if (!verification.verified || (verification.confirmations || 0) < 1) {
        return { success: false, status: "SETTLING", message: "Transaction still in mempool awaiting block confirmation." };
      }
      if (typeof verification.actualAmountZec === "number" && verification.actualAmountZec > 0) {
        payableAmountZec = Math.min(link.amountZec, verification.actualAmountZec);
      }
    }

    // 3. Fresh payout attempt directly from the entity's unique transparent escrow UTXO
    const MINING_FEE_ZEC = 0.0001;
    const netPayoutAmount = Math.max(0, Math.round((payableAmountZec - MINING_FEE_ZEC) * 100000000) / 100000000);
    checkPayoutCircuitBreaker(netPayoutAmount);

    try {
      const forwardResult = await zallet.sendShieldedPayout(
        customRecipientAddress?.trim() || link.recipientShieldedUa,
        netPayoutAmount,
        `VeilX Invoice: ${link.title || link.slug}`,
        undefined,
        link.paidTxid,
        escrowAddr,
        paylinkKey.privateKeyHex
      );
      if (forwardResult.txid && !forwardResult.opid) {
        const updated = await this.finalizePayLinkForward(slug, forwardResult.txid);
        return { success: true, status: "PAID", forwardTxid: forwardResult.txid, link: updated };
      } else if (forwardResult.opid) {
        await connectToDatabase().catch(() => {});
        await PaymentLink.findOneAndUpdate(
          { slug },
          { $set: { status: "FORWARD_PENDING", forwardOpid: forwardResult.opid, payoutError: undefined } }
        ).catch(() => {});
        const inMem = memoryStore.paylinks.find((l) => l.slug === slug);
        if (inMem) {
          inMem.status = "FORWARD_PENDING";
          inMem.forwardOpid = forwardResult.opid;
          inMem.payoutError = undefined;
        }
        return { success: true, status: "FORWARD_PENDING", forwardOpid: forwardResult.opid, link: inMem || link };
      } else if (forwardResult.txid) {
        const updated = await this.finalizePayLinkForward(slug, forwardResult.txid);
        return { success: true, status: "PAID", forwardTxid: forwardResult.txid, link: updated };
      }
    } catch (err: any) {
      const rawMsg = err?.message || String(err);
      const errMsg = rawMsg.replace(/t1[a-zA-Z0-9]{33}/g, "shielded escrow vault");
      const nextRetryCount = (link.forwardRetryCount || 0) + 1;
      const backoffScheduleMs = [30_000, 120_000, 600_000, 1_800_000];
      const backoffMs = backoffScheduleMs[Math.min(nextRetryCount - 1, backoffScheduleMs.length - 1)];
      const exhausted = nextRetryCount >= 8;
      const nextStatus = exhausted ? "FAILED" : "FORWARD_PENDING";
      const nextRetryAt = new Date(Date.now() + backoffMs);

      try {
        await connectToDatabase();
        await PaymentLink.findOneAndUpdate(
          { slug },
          {
            $set: {
              status: nextStatus,
              payoutError: errMsg,
              forwardRetryCount: nextRetryCount,
              nextForwardRetryAt: nextRetryAt,
              updatedAt: new Date(),
            },
          }
        );
      } catch (dbErr: any) {
        console.error("[dbService] Failed to persist PayLink retry backoff:", dbErr?.message || dbErr);
      }
      const inMem = memoryStore.paylinks.find((l) => l.slug === slug);
      if (inMem) {
        inMem.status = nextStatus;
        inMem.payoutError = errMsg;
        inMem.forwardRetryCount = nextRetryCount;
        inMem.nextForwardRetryAt = nextRetryAt;
        inMem.updatedAt = new Date();
      }
      throw new Error(`PAYOUT_RETRY_FAILED: ${errMsg}`);
    }
  },

  /**
   * Manual or background retry for direct payment request payout forwarding.
   * Disburses payout directly from the unique deterministic escrow address derived for this request ID.
   */
  async retryForwardRequest(id: string, requestedByUsername?: string, customRecipientAddress?: string) {
    const request = await this.getRequestById(id);
    if (!request) throw new Error("REQUEST_NOT_FOUND");

    if (requestedByUsername) {
      const cleanUser = requestedByUsername.replace("@", "").toLowerCase();
      const cleanRequester = (request.requesterUsernameSnapshot || "").toLowerCase();
      if (cleanUser !== cleanRequester) {
        throw new Error("UNAUTHORIZED: Only the request creator can trigger payout retries.");
      }
    }

    if (request.status === "FULFILLED" && request.forwardTxid) {
      return { success: true, message: "Payment request payout already settled.", forwardTxid: request.forwardTxid, request };
    }

    if (!["FORWARD_PENDING", "SETTLING", "FULFILLED"].includes(request.status)) {
      throw new Error(`CANNOT_RETRY_PAYOUT: Request status is '${request.status}' (expected 'FORWARD_PENDING', 'SETTLING', or 'FULFILLED').`);
    }

    // Acquire atomic forward lock to prevent concurrent double-payouts
    try {
      await connectToDatabase();
      const lockCutoff = new Date(Date.now() - 60 * 1000);
      const locked = await PaymentRequest.findOneAndUpdate(
        {
          _id: id,
          status: { $in: ["FORWARD_PENDING", "SETTLING", "FULFILLED"] },
          forwardTxid: { $exists: false },
          $or: [{ forwardAttemptAt: { $exists: false } }, { forwardAttemptAt: null }, { forwardAttemptAt: { $lt: lockCutoff } }],
        },
        { $set: { forwardAttemptAt: new Date() } },
        { new: true }
      ).lean();
      if (!locked) {
        throw new Error("PAYOUT_IN_PROGRESS: Another forward attempt is already running or completed.");
      }
    } catch (lockErr: any) {
      if (lockErr?.message?.includes("PAYOUT_IN_PROGRESS")) throw lockErr;
      if (IS_PRODUCTION) throw new Error("Database lock error during Request forward.");
    }

    // 1. If opid is present, poll it first
    if (request.forwardOpid) {
      try {
        const opStatus = await zallet.pollOperationStatus(request.forwardOpid, 1, 0);
        if (opStatus.status === "success" && opStatus.txid) {
          const updated = await this.finalizeRequestForward(id, opStatus.txid);
          return { success: true, status: "FULFILLED", forwardTxid: opStatus.txid, request: updated };
        }
      } catch (e) {
        // Continue to fresh attempt
      }
    }

    // 2. Verify that the payer's transaction has at least 1 confirmation
    const reqKey = deriveTipEscrowKeypair(id, ACTIVE_NETWORK);
    const escrowAddr = request.escrowDepositAddress || request.transparentDepositAddress || reqKey.address;

    let payableAmountZec = request.amountZec;
    if ((request.status === "SETTLING" || request.status === "FULFILLED") && request.paidTxid) {
      const verification = await zallet.verifyPaymentTransaction({
        txid: request.paidTxid,
        expectedAddress: escrowAddr,
        expectedAmountZec: request.amountZec,
        minConfirmations: 1,
      });
      if (!verification.verified || (verification.confirmations || 0) < 1) {
        return { success: false, status: "SETTLING", message: "Transaction still in mempool awaiting block confirmation." };
      }
      if (typeof verification.actualAmountZec === "number" && verification.actualAmountZec > 0) {
        payableAmountZec = Math.min(request.amountZec, verification.actualAmountZec);
      }
    }

    // 3. Fresh payout attempt directly from the request's unique transparent escrow UTXO
    const MINING_FEE_ZEC = 0.0001;
    const netPayoutAmount = Math.max(0, Math.round((payableAmountZec - MINING_FEE_ZEC) * 100000000) / 100000000);
    checkPayoutCircuitBreaker(netPayoutAmount);

    try {
      const forwardResult = await zallet.sendShieldedPayout(
        customRecipientAddress?.trim() || request.recipientShieldedUa,
        netPayoutAmount,
        request.memo || "VeilX Payment Request Fulfilled",
        undefined,
        request.paidTxid,
        escrowAddr,
        reqKey.privateKeyHex
      );
      if (forwardResult.txid && !forwardResult.opid) {
        const updated = await this.finalizeRequestForward(id, forwardResult.txid);
        return { success: true, status: "FULFILLED", forwardTxid: forwardResult.txid, request: updated };
      } else if (forwardResult.opid) {
        await connectToDatabase().catch(() => {});
        await PaymentRequest.findByIdAndUpdate(
          id,
          { $set: { status: "FORWARD_PENDING", forwardOpid: forwardResult.opid, payoutError: undefined } }
        ).catch(() => {});
        const inMem = memoryStore.requests.find((r) => r._id === id || r.id === id);
        if (inMem) {
          inMem.status = "FORWARD_PENDING";
          inMem.forwardOpid = forwardResult.opid;
          inMem.payoutError = undefined;
        }
        return { success: true, status: "FORWARD_PENDING", forwardOpid: forwardResult.opid, request: inMem || request };
      } else if (forwardResult.txid) {
        const updated = await this.finalizeRequestForward(id, forwardResult.txid);
        return { success: true, status: "FULFILLED", forwardTxid: forwardResult.txid, request: updated };
      }
    } catch (err: any) {
      const rawMsg = err?.message || String(err);
      const errMsg = rawMsg.replace(/t1[a-zA-Z0-9]{33}/g, "shielded escrow vault");
      const nextRetryCount = (request.forwardRetryCount || 0) + 1;
      const backoffScheduleMs = [30_000, 120_000, 600_000, 1_800_000];
      const backoffMs = backoffScheduleMs[Math.min(nextRetryCount - 1, backoffScheduleMs.length - 1)];
      const exhausted = nextRetryCount >= 8;
      const nextStatus = exhausted ? "FAILED" : "FORWARD_PENDING";
      const nextRetryAt = new Date(Date.now() + backoffMs);

      try {
        await connectToDatabase();
        await PaymentRequest.findByIdAndUpdate(
          id,
          {
            $set: {
              status: nextStatus,
              payoutError: errMsg,
              forwardRetryCount: nextRetryCount,
              nextForwardRetryAt: nextRetryAt,
              updatedAt: new Date(),
            },
          }
        );
      } catch (dbErr: any) {
        console.error("[dbService] Failed to persist Request retry backoff:", dbErr?.message || dbErr);
      }
      const inMem = memoryStore.requests.find((r) => r._id === id || r.id === id);
      if (inMem) {
        inMem.status = nextStatus;
        inMem.payoutError = errMsg;
        inMem.forwardRetryCount = nextRetryCount;
        inMem.nextForwardRetryAt = nextRetryAt;
        inMem.updatedAt = new Date();
      }
      throw new Error(`PAYOUT_RETRY_FAILED: ${errMsg}`);
    }
  },

  /**
   * Reconciles all pending invoice and request payouts across the system (Robot queue)
   */
  async reconcilePendingForwards() {
    let pendingLinks: any[] = [];
    let pendingRequests: any[] = [];
    let isMongo = false;

    const now = new Date();
    try {
      await connectToDatabase();
      isMongo = true;
      const retryFilter = {
        status: { $in: ["FORWARD_PENDING", "SETTLING"] },
        $and: [
          { $or: [{ nextForwardRetryAt: { $exists: false } }, { nextForwardRetryAt: null }, { nextForwardRetryAt: { $lte: now } }] },
          { $or: [{ forwardRetryCount: { $exists: false } }, { forwardRetryCount: { $lt: 8 } }] },
        ],
      };
      const [links, reqs] = await Promise.all([
        PaymentLink.find(retryFilter).sort({ updatedAt: 1 }).limit(50).lean(),
        PaymentRequest.find(retryFilter).sort({ updatedAt: 1 }).limit(50).lean(),
      ]);
      pendingLinks = links || [];
      pendingRequests = reqs || [];
    } catch (e) {
      if (IS_PRODUCTION) {
        throw new Error("DATABASE_UNAVAILABLE: Cannot query pending forwards for reconciliation.");
      }
    }

    if (!isMongo) {
      pendingLinks = memoryStore.paylinks.filter(
        (l) =>
          (l.status === "FORWARD_PENDING" || l.status === "SETTLING") &&
          (!l.nextForwardRetryAt || new Date(l.nextForwardRetryAt) <= now) &&
          (l.forwardRetryCount || 0) < 8
      );
      pendingRequests = memoryStore.requests.filter(
        (r) =>
          (r.status === "FORWARD_PENDING" || r.status === "SETTLING") &&
          (!r.nextForwardRetryAt || new Date(r.nextForwardRetryAt) <= now) &&
          (r.forwardRetryCount || 0) < 8
      );
    }

    const results: any[] = [];

    // Process PayLinks
    for (const link of pendingLinks) {
      try {
        const res = await this.retryForwardPayLink(link.slug);
        results.push({ type: "paylink", slug: link.slug, ...res });
      } catch (err: any) {
        results.push({ type: "paylink", slug: link.slug, status: "FORWARD_PENDING", error: err.message });
      }
    }

    // Process Requests
    for (const req of pendingRequests) {
      const id = (req._id || req.id).toString();
      try {
        const res = await this.retryForwardRequest(id);
        results.push({ type: "request", id, ...res });
      } catch (err: any) {
        results.push({ type: "request", id, status: "FORWARD_PENDING", error: err.message });
      }
    }

    return results;
  },
};
