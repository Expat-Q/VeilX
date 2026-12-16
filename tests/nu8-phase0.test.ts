(process.env as any).NODE_ENV = "test";
import assert from "assert";
import {
  NU7_CONSENSUS_BRANCH_ID,
  NU8_CONSENSUS_BRANCH_ID,
  NU8_ACTIVATION_HEIGHT,
  getConsensusBranchIdForHeight,
} from "../src/lib/zcash";
import { validateZcashAddressFull } from "../src/lib/zcash-address";

// Minimal Bech32m encoder for deterministic ZIP 316 Rev 2 (zu1/tu1/zutest1/tutest1) test vectors
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) chk ^= GEN[i];
    }
  }
  return chk;
}
function hrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}
function encodeBech32m(hrp: string, data5Bit: number[]): string {
  const values = hrpExpand(hrp).concat(data5Bit).concat([0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ 0x2bc830a3;
  const checksum: number[] = [];
  for (let p = 0; p < 6; p++) checksum.push((mod >>> (5 * (5 - p))) & 31);
  return hrp + "1" + data5Bit.concat(checksum).map((d) => CHARSET[d]).join("");
}

async function main() {
  console.log("\n==========================================================================");
  console.log("  VeilX — NU8 Phase 0 Consensus & ZIP 316 Rev 2 Verification Suite");
  console.log("==========================================================================\n");

  let passed = 0;
  let failed = 0;
  async function run(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`❌ [FAIL] ${name}: ${err?.message || err}`);
      failed++;
    }
  }

  await run("1. NU8 constants match ZIP 280 (0x42E13092, Mainnet 3,685,000, Testnet 4,726,000)", () => {
    assert.strictEqual(NU7_CONSENSUS_BRANCH_ID, 0x77190ad9);
    assert.strictEqual(NU8_CONSENSUS_BRANCH_ID, 0x42e13092);
    assert.strictEqual(NU8_ACTIVATION_HEIGHT.mainnet, 3_685_000);
    assert.strictEqual(NU8_ACTIVATION_HEIGHT.testnet, 4_726_000);
  });

  await run("2. Height-aware Mainnet branch ID switches from NU7 to NU8 at exact activation boundary", () => {
    assert.strictEqual(getConsensusBranchIdForHeight(3_682_773, "mainnet"), NU7_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(3_684_998, "mainnet"), NU7_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(3_684_999, "mainnet"), NU8_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(3_685_000, "mainnet"), NU8_CONSENSUS_BRANCH_ID);
  });

  await run("3. Height-aware Testnet branch ID selects NU8 (active since block 4,726,000)", () => {
    assert.strictEqual(getConsensusBranchIdForHeight(4_725_998, "testnet"), NU7_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(4_725_999, "testnet"), NU8_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(4_726_000, "testnet"), NU8_CONSENSUS_BRANCH_ID);
    assert.strictEqual(getConsensusBranchIdForHeight(undefined, "testnet"), NU8_CONSENSUS_BRANCH_ID);
  });

  const dummyPayload = Array.from({ length: 72 }, (_, i) => i % 32);

  await run("4. ZIP 316 Rev 2 Mainnet zu1 (shielded-only) & tu1 (PQ transparent) addresses validate", () => {
    const zu1 = encodeBech32m("zu", dummyPayload);
    const tu1 = encodeBech32m("tu", dummyPayload);
    const r1 = validateZcashAddressFull(zu1, "mainnet");
    const r2 = validateZcashAddressFull(tu1, "mainnet");
    assert.strictEqual(r1.isValid, true);
    assert.strictEqual(r1.type, "unified");
    assert.strictEqual(r1.network, "mainnet");
    assert.strictEqual(r2.isValid, true);
    assert.strictEqual(r2.type, "unified");
    assert.strictEqual(r2.network, "mainnet");
  });

  await run("5. ZIP 316 Rev 2 Testnet zutest1 & tutest1 validate on testnet and reject on mainnet", () => {
    const zutest1 = encodeBech32m("zutest", dummyPayload);
    const tutest1 = encodeBech32m("tutest", dummyPayload);
    assert.strictEqual(validateZcashAddressFull(zutest1, "testnet").isValid, true);
    assert.strictEqual(validateZcashAddressFull(tutest1, "testnet").isValid, true);

    const cross = validateZcashAddressFull(zutest1, "mainnet");
    assert.strictEqual(cross.isValid, false);
    assert.strictEqual(cross.isNetworkMismatch, true);
  });

  await run("6. Corrupted ZIP 316 Rev 2 Bech32m checksum is rejected", () => {
    const tu1 = encodeBech32m("tu", dummyPayload);
    const corrupted = tu1.slice(0, -1) + (tu1.endsWith("q") ? "p" : "q");
    assert.strictEqual(validateZcashAddressFull(corrupted, "mainnet").isValid, false);
  });

  console.log("\n--------------------------------------------------------------------------");
  console.log(`NU8 Phase 0 Tests: ${passed} / ${passed + failed} passed (${Math.round((passed / (passed + failed)) * 100)}%)`);
  console.log("--------------------------------------------------------------------------\n");
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
