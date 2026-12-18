(process.env as any).NODE_ENV = "test";
import assert from "assert";
import {
  validateViewingKey,
  encryptViewingKey,
  decryptViewingKey,
} from "../src/lib/viewing-keys";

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
  console.log("  VeilX — Phase 2 Opt-In Viewing Key (UIVK) & Encryption Test Suite");
  console.log("==========================================================================\n");

  let passed = 0;
  let failed = 0;
  const run = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (e: any) {
      console.error(`❌ [FAIL] ${name}: ${e?.message || e}`);
      failed++;
    }
  };

  const payload = Array.from({ length: 96 }, (_, i) => (i * 7) % 32);
  const validUivkMain = encodeBech32m("uivk", payload);
  const validUviewMain = encodeBech32m("uview", payload);
  const validUivkTest = encodeBech32m("uivktest", payload);

  run("1. Validates Mainnet UIVK & UFVK Bech32m checksums and generates 12-char fingerprint", () => {
    const r1 = validateViewingKey(validUivkMain, "mainnet");
    assert.strictEqual(r1.valid, true);
    assert.strictEqual(r1.keyType, "uivk");
    assert.strictEqual(r1.fingerprint?.length, 12);

    const r2 = validateViewingKey(validUviewMain, "mainnet");
    assert.strictEqual(r2.valid, true);
    assert.strictEqual(r2.keyType, "ufvk");
  });

  run("2. Hard-blocks spending keys (secret-extended-key / uask)", () => {
    const r1 = validateViewingKey("secret-extended-key-main1abc123", "mainnet");
    assert.strictEqual(r1.valid, false);
    assert(r1.error?.includes("SECURITY_BLOCK"));

    const r2 = validateViewingKey("uask1abc123", "mainnet");
    assert.strictEqual(r2.valid, false);
    assert(r2.error?.includes("SECURITY_BLOCK"));
  });

  run("3. Rejects cross-network viewing keys and corrupted checksums", () => {
    const cross = validateViewingKey(validUivkTest, "mainnet");
    assert.strictEqual(cross.valid, false);
    assert(cross.error?.includes("Network mismatch"));

    const corrupted = validUivkMain.slice(0, -1) + (validUivkMain.endsWith("q") ? "p" : "q");
    assert.strictEqual(validateViewingKey(corrupted, "mainnet").valid, false);
  });

  run("4. AES-256-GCM encryption/decryption round-trips cleanly and rejects tampering", () => {
    const enc = encryptViewingKey(validUivkMain);
    assert(enc.startsWith("v1:"));
    assert(!enc.includes(validUivkMain));
    assert.strictEqual(decryptViewingKey(enc), validUivkMain);

    const tampered = enc.slice(0, -2) + (enc.endsWith("00") ? "ff" : "00");
    assert.throws(() => decryptViewingKey(tampered));
  });

  console.log("\n--------------------------------------------------------------------------");
  console.log(`Viewing Key Phase 2 Tests: ${passed} / ${passed + failed} passed (${Math.round((passed / (passed + failed)) * 100)}%)`);
  console.log("--------------------------------------------------------------------------\n");
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main();
