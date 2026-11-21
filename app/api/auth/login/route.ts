import { NextResponse, type NextRequest } from "next/server";
import { attachSession } from "@/lib/authCookie";
import { startMonitor } from "@/lib/monitor";
import { hashPassword, verifyPassword } from "@/lib/password";
import { clientIp, consume, reset, tooMany } from "@/lib/ratelimit";
import { signChallenge } from "@/lib/session";
import { findUser, store } from "@/lib/store";

let dummyHash: Promise<string> | null = null;
const WINDOW = 10 * 60_000;

export async function POST(req: NextRequest) {
  startMonitor();
  let body: { email?: unknown; password?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password || email.length > 200 || password.length > 200) return NextResponse.json({ error: "Completează emailul și parola" }, { status: 400 });

  // rate limiting pe trei axe: același IP (orice cont), același cont (de oriunde), aceeași pereche IP+cont
  const ip = clientIp(req.headers);
  const kIp = `login:ip:${ip}`, kEm = `login:email:${email}`, kPair = `login:pair:${ip}|${email}`;
  const rl = [consume(kIp, 30, WINDOW), consume(kEm, 10, WINDOW), consume(kPair, 6, WINDOW)];
  const blocked = rl.find((r) => !r.ok);
  if (blocked) return tooMany(Math.max(...rl.map((r) => (r.ok ? 0 : r.retryAfter))), "Prea multe încercări de autentificare.");

  const user = await findUser(email);
  if (!store().hydrated) return NextResponse.json({ error: "Baza de date nu răspunde momentan. Încearcă din nou în câteva secunde." }, { status: 503 });
  dummyHash ??= hashPassword("dummy-password");
  const ok = await verifyPassword(password, user?.hash ?? (await dummyHash)); // timp constant și când userul nu există
  if (!user || !ok) return NextResponse.json({ error: "Email sau parolă incorectă" }, { status: 401 });

  reset(kPair);
  reset(kEm);
  try {
    if (user.totpEnabled) {
      // parola e corectă, dar contul are 2FA: nu emitem sesiune până la codul TOTP
      return NextResponse.json({ ok: true, need2fa: true, challenge: await signChallenge(user.email) }, { headers: { "Cache-Control": "no-store" } });
    }
    const res = NextResponse.json({ ok: true });
    await attachSession(res, req, user.email, user.tokenVersion);
    return res;
  } catch {
    return NextResponse.json({ error: "Configurare lipsă pe server: setează AUTH_SECRET (minim 16 caractere) în .env.local." }, { status: 500 });
  }
}
