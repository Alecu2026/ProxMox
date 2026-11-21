import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { checkSecondFactor } from "@/lib/accounts";
import { attachSession } from "@/lib/authCookie";
import { clientIp, consume, reset, tooMany } from "@/lib/ratelimit";
import { verifyChallenge } from "@/lib/session";
import { findUser } from "@/lib/store";

/** POST {challenge, code} — al doilea pas al autentificării: cod TOTP (6 cifre) sau cod de recuperare. */
export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => null)) as { challenge?: unknown; code?: unknown } | null;
  const challenge = typeof b?.challenge === "string" ? b.challenge : "";
  const code = typeof b?.code === "string" ? b.code.slice(0, 40) : "";
  const email = await verifyChallenge(challenge);
  if (!email) return NextResponse.json({ error: "Verificarea a expirat. Autentifică-te din nou.", expired: true }, { status: 401 });

  const ip = clientIp(req.headers);
  const kCh = `2fa:ch:${createHash("sha256").update(challenge).digest("hex").slice(0, 24)}`, kEm = `2fa:email:${email}`, kIp = `2fa:ip:${ip}`;
  // maxim 5 coduri greșite per verificare (apoi trebuie reluat login-ul), 10 / 10 min per cont, 30 / 10 min per IP
  const rl = [consume(kCh, 5, 5 * 60_000), consume(kEm, 10, 10 * 60_000), consume(kIp, 30, 10 * 60_000)];
  const blocked = rl.find((r) => !r.ok);
  if (blocked) return tooMany(Math.max(...rl.map((r) => (r.ok ? 0 : r.retryAfter))), "Prea multe coduri greșite. Autentifică-te din nou mai târziu.");

  const user = await findUser(email);
  if (!user || !user.totpEnabled || !code.trim()) return NextResponse.json({ error: "Cod incorect" }, { status: 401 });
  const method = await checkSecondFactor(user, code);
  if (!method) return NextResponse.json({ error: "Cod incorect sau expirat" }, { status: 401 });

  reset(kCh);
  reset(kEm);
  const res = NextResponse.json({ ok: true, method, recoveryLeft: user.recovery.length });
  await attachSession(res, req, user.email, user.tokenVersion);
  return res;
}
