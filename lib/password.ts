import { randomBytes, scrypt as scryptCallback, ScryptOptions, timingSafeEqual } from "node:crypto";

const scrypt = (password: string | Buffer, salt: Buffer, keyLength: number, options: ScryptOptions) => new Promise<Buffer>((resolve, reject) => {
  scryptCallback(password, salt, keyLength, options, (error, derivedKey) => {
    if (error) reject(error);
    else resolve(derivedKey);
  });
});
const N = 16_384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const MAX_MEMORY = 64 * 1024 * 1024;

export function isValidPassword(value: string): boolean {
  return value.length >= 12 && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);
}

export async function hashPassword(password: string): Promise<string> {
  if (!isValidPassword(password)) throw new Error("INVALID_PASSWORD");
  const salt = randomBytes(16);
  const key = (await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEMORY })) as Buffer;
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, encoded: string | null): Promise<boolean> {
  if (password.length > 128) return false;
  if (!encoded) {
    await scrypt(password, Buffer.alloc(16), KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEMORY });
    return false;
  }
  const [scheme, nText, rText, pText, saltText, keyText, extra] = encoded.split("$");
  const n = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  if (scheme !== "scrypt" || extra !== undefined || n !== N || r !== R || p !== P || !saltText || !keyText) return false;
  try {
    const salt = Buffer.from(saltText, "base64url");
    const expected = Buffer.from(keyText, "base64url");
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = (await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEMORY })) as Buffer;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
