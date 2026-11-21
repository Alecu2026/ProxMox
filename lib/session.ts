// Sesiune și „provocare 2FA”, semnate HMAC-SHA256 (Web Crypto) — funcționează atât în proxy.ts cât și în route handlers.
export const SESSION_COOKIE = "pvmon_session";
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function key(): Promise<CryptoKey | null> {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) return null;
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signPayload(payload: Record<string, unknown>): Promise<string> {
  const k = await key();
  if (!k) throw new Error("AUTH_SECRET lipsește sau e prea scurt (min. 16 caractere)");
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

async function readPayload(token: string | undefined | null): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    const k = await key();
    if (!k) return null;
    const ok = await crypto.subtle.verify("HMAC", k, b64urlDecode(sig) as BufferSource, enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as Record<string, unknown>;
    return typeof p.x === "number" && p.x >= Date.now() ? p : null;
  } catch {
    return null;
  }
}

export interface SessionInfo {
  email: string;
  /** versiunea sesiunii utilizatorului la emitere (se schimbă la schimbarea parolei / dezactivarea 2FA) */
  v: number;
}

export async function signSession(email: string, v = 0, ttlMs = SESSION_TTL_MS): Promise<string> {
  return signPayload({ e: email, v, x: Date.now() + ttlMs });
}

/** Returnează sesiunea dacă tokenul e valid și neexpirat (versiunea se verifică separat, în rute). */
export async function verifySession(token: string | undefined | null): Promise<SessionInfo | null> {
  const p = await readPayload(token);
  if (!p || typeof p.e !== "string") return null; // tokenurile de provocare nu au „e”: nu pot fi folosite ca sesiune
  return { email: p.e, v: typeof p.v === "number" ? p.v : 0 };
}

/** Token scurt (5 min) emis după parola corectă, când contul are 2FA; se schimbă pe sesiune după codul TOTP. */
export async function signChallenge(email: string): Promise<string> {
  return signPayload({ c: email, x: Date.now() + CHALLENGE_TTL_MS });
}
export async function verifyChallenge(token: string | undefined | null): Promise<string | null> {
  const p = await readPayload(token);
  return p && typeof p.c === "string" ? p.c : null;
}
