import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from "node:crypto";
import { env } from "../config/env.js";

const KEY = Buffer.from(env.TOTP_ENCRYPTION_KEY, "hex"); // 32 bytes → AES-256

// AES-256-GCM: encrypts *and* authenticates, so tampered ciphertext fails to
// decrypt instead of silently producing garbage. Stored as
// "v1.<iv>.<authTag>.<ciphertext>" (base64url). The version prefix leaves room
// to rotate keys or change algorithm later.
export function encrypt(plaintext) {
  const iv = randomBytes(12); // must be unique per encryption; never reuse with the same key
  const cipher = createCipheriv("aes-256-gcm", KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv, tag, ciphertext].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function decrypt(stored) {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== "v1") throw new Error(`Unsupported ciphertext version: ${version}`);
  const decipher = createDecipheriv("aes-256-gcm", KEY, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

// Plain SHA-256 is fine for recovery codes and device tokens: they are long
// random values, so there's nothing to brute-force. (Passwords are short and
// human-chosen, which is why those use slow bcrypt instead.)
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// No 0/o, 1/l/i: easy to read off paper and type.
const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

// "k7m2p-x9qbr": 10 characters ≈ 49 bits of randomness. randomInt is
// uniform, unlike `randomByte % 31`, which would favour some characters.
export function generateRecoveryCode() {
  let out = "";
  for (let i = 0; i < 10; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

// Accept "K7M2P-X9QBR", "k7m2px9qbr", "k7m2p x9qbr"...
export const normalizeRecoveryCode = (code) => code.toLowerCase().replace(/[\s-]/g, "");

// Device token: "dg_" + 32 random bytes. The prefix makes it obvious what a
// leaked string is (and lets secret scanners on GitHub etc. spot it); the
// random part is 256 bits, so a fast SHA-256 hash is enough to store it.
export const generateDeviceToken = () => `dg_${randomBytes(32).toString("base64url")}`;
