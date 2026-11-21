import "server-only";
import QRCode from "qrcode";
import type { AccountStatus } from "./accounts-types";
import { decrypt, encrypt } from "./agents";
import { dbConfigured, prisma } from "./db";
import { hashPassword, verifyPassword } from "./password";
import { findUser, type UserDoc } from "./store";
import { generateRecoveryCodes, generateSecret, hashRecovery, otpauthUrl, verifyTotp } from "./totp";

/** Modificările de cont se salvează în DB (și în memorie). Fără DB, contul există doar în memorie → 2FA nu se poate activa. */
export const accountsPersistent = (): boolean => dbConfigured();

async function save(u: UserDoc, patch: Partial<UserDoc>): Promise<void> {
  if (dbConfigured()) {
    await prisma().pvUser.update({
      where: { email: u.email },
      data: {
        ...(patch.hash !== undefined && { hash: patch.hash }),
        ...(patch.totpEnabled !== undefined && { totpEnabled: patch.totpEnabled }),
        ...(patch.totpSecretEnc !== undefined && { totpSecretEnc: patch.totpSecretEnc }),
        ...(patch.totpPendingEnc !== undefined && { totpPendingEnc: patch.totpPendingEnc }),
        ...(patch.totpLastStep !== undefined && { totpLastStep: patch.totpLastStep }),
        ...(patch.recovery !== undefined && { recoveryHashes: patch.recovery.join("\n") }),
        ...(patch.tokenVersion !== undefined && { tokenVersion: patch.tokenVersion }),
      },
    });
  }
  Object.assign(u, patch); // memoria se actualizează doar după ce scrierea în DB a reușit
}

export async function getUser(email: string): Promise<UserDoc | null> {
  return findUser(email);
}

export type { AccountStatus };
export const statusOf = (u: UserDoc): AccountStatus => ({ email: u.email, totpEnabled: u.totpEnabled, recoveryLeft: u.recovery.length, persistent: accountsPersistent() });

/* ───────────────────────── verificarea celui de-al doilea factor ───────────────────────── */

/**
 * Acceptă un cod TOTP (o singură dată per pas de 30 s) sau un cod de recuperare (de unică folosință).
 * Întoarce metoda folosită sau null.
 */
export async function checkSecondFactor(u: UserDoc, input: string): Promise<"totp" | "recovery" | null> {
  const raw = input.trim();
  if (u.totpEnabled && u.totpSecretEnc) {
    const step = verifyTotp(decrypt(u.totpSecretEnc), raw, u.totpLastStep);
    if (step != null) {
      await save(u, { totpLastStep: step });
      return "totp";
    }
  }
  if (/^[0-9a-fA-F]{5}-?[0-9a-fA-F]{5}$/.test(raw)) {
    const h = hashRecovery(raw);
    if (u.recovery.includes(h)) {
      await save(u, { recovery: u.recovery.filter((x) => x !== h) }); // se consumă
      return "recovery";
    }
  }
  return null;
}

/* ───────────────────────── configurare 2FA ───────────────────────── */

export async function beginSetup(u: UserDoc): Promise<{ secret: string; otpauth: string; qr: string }> {
  const secret = generateSecret();
  await save(u, { totpPendingEnc: encrypt(secret) });
  const otpauth = otpauthUrl(secret, u.email);
  return { secret, otpauth, qr: await QRCode.toDataURL(otpauth, { margin: 1, width: 224, errorCorrectionLevel: "M" }) };
}

/** Confirmă configurarea cu un cod din aplicație și întoarce codurile de recuperare (se afișează o singură dată). */
export async function enableTotp(u: UserDoc, code: string): Promise<string[] | null> {
  if (!u.totpPendingEnc) return null;
  const secret = decrypt(u.totpPendingEnc);
  const step = verifyTotp(secret, code, null);
  if (step == null) return null;
  const codes = generateRecoveryCodes(10);
  await save(u, { totpEnabled: true, totpSecretEnc: u.totpPendingEnc, totpPendingEnc: null, totpLastStep: step, recovery: codes.map(hashRecovery) });
  return codes;
}

export async function regenerateRecovery(u: UserDoc): Promise<string[]> {
  const codes = generateRecoveryCodes(10);
  await save(u, { recovery: codes.map(hashRecovery) });
  return codes;
}

/** Dezactivează 2FA și invalidează sesiunile existente. Întoarce noua versiune de sesiune. */
export async function disableTotp(u: UserDoc): Promise<number> {
  const v = u.tokenVersion + 1;
  await save(u, { totpEnabled: false, totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null, recovery: [], tokenVersion: v });
  return v;
}

/* ───────────────────────── parolă ───────────────────────── */

export const passwordMatches = (u: UserDoc, pw: string): Promise<boolean> => verifyPassword(pw, u.hash);

/** Schimbă parola și invalidează toate celelalte sesiuni. Întoarce noua versiune de sesiune. */
export async function changePassword(u: UserDoc, next: string): Promise<number> {
  const v = u.tokenVersion + 1;
  await save(u, { hash: await hashPassword(next), tokenVersion: v });
  return v;
}
