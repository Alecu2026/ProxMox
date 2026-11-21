// TOTP (RFC 6238) cu HMAC-SHA1, 6 cifre, pas de 30 s — compatibil cu Google Authenticator, Authy, 1Password, Microsoft Authenticator.
// Fără dependențe externe; fără importuri specifice Next (se poate testa direct cu Node).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Secret nou: 20 de octeți aleatori (160 de biți), în base32 (ce introduci în aplicația de autentificare). */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

export const STEP_SECONDS = 30;
export const stepOf = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS);

/** Codul de `digits` cifre pentru un pas de timp. */
export function totpAt(secret: string, step: number, digits = 6): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const off = h[h.length - 1] & 0xf;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Verifică un cod în fereastra ±1 pas (toleranță pentru ceasuri ușor decalate).
 * `lastStep`: ultimul pas deja folosit — un cod din același pas (sau mai vechi) e respins (anti-replay).
 * Întoarce pasul potrivit sau null.
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null | undefined, nowMs = Date.now()): number | null {
  const c = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const cur = stepOf(nowMs);
  let found: number | null = null;
  for (const s of [cur - 1, cur, cur + 1]) {
    if (safeEq(totpAt(secret, s), c) && (lastStep == null || s > lastStep)) found = found == null || s > found ? s : found;
  }
  return found;
}

export function otpauthUrl(secret: string, account: string, issuer = "Proxmox Monitor"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

/* ───────────────────────── coduri de recuperare ───────────────────────── */

/** 10 coduri de unică folosință, de forma „a1b2c-d3e4f” (afișate o singură dată). */
export function generateRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const h = randomBytes(5).toString("hex");
    return `${h.slice(0, 5)}-${h.slice(5)}`;
  });
}
export const normalizeRecovery = (s: string): string => s.trim().toLowerCase().replace(/[^a-f0-9]/g, "");
export const hashRecovery = (code: string): string => createHash("sha256").update(`pvmon-recovery|${normalizeRecovery(code)}`).digest("hex");
