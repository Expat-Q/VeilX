import crypto from "crypto";
import { verifyBech32Encoding } from "@/lib/zcash-address";

export type ViewingKeyType = "uivk" | "ufvk";
export type ViewingKeyNetwork = "mainnet" | "testnet";

export interface ViewingKeyValidationResult {
  valid: boolean;
  keyType?: ViewingKeyType;
  network?: ViewingKeyNetwork;
  fingerprint?: string;
  error?: string;
}

/**
 * Validates a Zcash ZIP-316 Bech32m Unified Incoming Viewing Key (uivk1 / uivktest1)
 * or Unified Full Viewing Key (uview1 / uviewtest1).
 * Strictly rejects spending keys (secret-extended-key / uask) and cross-network keys.
 */
export function validateViewingKey(
  rawKey: string,
  expectedNetwork: ViewingKeyNetwork
): ViewingKeyValidationResult {
  const clean = (rawKey || "").trim();
  if (!clean) {
    return { valid: false, error: "Viewing key is empty." };
  }

  // Hard guard: never accept spending keys
  if (
    clean.startsWith("secret-extended-key") ||
    clean.startsWith("uask") ||
    clean.startsWith("zsk")
  ) {
    return {
      valid: false,
      error: "SECURITY_BLOCK: Never paste a spending key or seed phrase. Only read-only viewing keys (uivk1 / uview1) are accepted.",
    };
  }

  const specs: Array<{ prefix: string; hrp: string; keyType: ViewingKeyType; network: ViewingKeyNetwork }> = [
    { prefix: "uivk1", hrp: "uivk", keyType: "uivk", network: "mainnet" },
    { prefix: "uview1", hrp: "uview", keyType: "ufvk", network: "mainnet" },
    { prefix: "uivktest1", hrp: "uivktest", keyType: "uivk", network: "testnet" },
    { prefix: "uviewtest1", hrp: "uviewtest", keyType: "ufvk", network: "testnet" },
  ];

  for (const spec of specs) {
    if (clean.startsWith(spec.prefix)) {
      if (spec.network !== expectedNetwork) {
        return {
          valid: false,
          error: `Network mismatch: expected a Zcash ${expectedNetwork} viewing key (${expectedNetwork === "mainnet" ? "uivk1 / uview1" : "uivktest1 / uviewtest1"}).`,
        };
      }
      if (!verifyBech32Encoding(clean, spec.hrp, "bech32m")) {
        return {
          valid: false,
          error: "Invalid ZIP-316 Bech32m checksum on viewing key. Please copy the complete key and retry.",
        };
      }
      const fingerprint = crypto
        .createHash("sha256")
        .update(clean)
        .digest("hex")
        .slice(0, 12);

      return {
        valid: true,
        keyType: spec.keyType,
        network: spec.network,
        fingerprint,
      };
    }
  }

  return {
    valid: false,
    error: `Unrecognized viewing key prefix. Expected ${expectedNetwork === "mainnet" ? "uivk1... (preferred) or uview1..." : "uivktest1... or uviewtest1..."}.`,
  };
}

function getViewingKeyCipherKey(): Buffer {
  const secret =
    process.env.VIEWING_KEY_ENCRYPTION_SECRET ||
    process.env.SESSION_SECRET ||
    "";
  if (process.env.NODE_ENV === "production" && secret.length < 32) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: VIEWING_KEY_ENCRYPTION_SECRET or SESSION_SECRET (>=32 chars) is required in production."
    );
  }
  const effective = secret || "veilx-local-dev-viewing-key-secret-32bytes";
  return crypto.createHash("sha256").update(`veilx-vk-v1:${effective}`).digest();
}

/**
 * Encrypts a viewing key using AES-256-GCM before persisting to MongoDB.
 */
export function encryptViewingKey(plaintextKey: string): string {
  const key = getViewingKeyCipherKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextKey.trim(), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts a stored AES-256-GCM viewing key (server-side only, never returned to clients).
 */
export function decryptViewingKey(ciphertext: string): string {
  const parts = (ciphertext || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted viewing key format.");
  }
  const [, ivHex, tagHex, encHex] = parts;
  const key = getViewingKeyCipherKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
