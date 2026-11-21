import { NextResponse, type NextRequest } from "next/server";
import { accountsPersistent, beginSetup, checkSecondFactor, disableTotp, enableTotp, getUser, passwordMatches, regenerateRecovery, statusOf } from "@/lib/accounts";
import { attachSession } from "@/lib/authCookie";
import { guard, isDenied } from "@/lib/guard";
import { consume, tooMany } from "@/lib/ratelimit";

/** POST {action: setup | enable | regen | disable, code?, password?} — gestionarea 2FA a contului curent. */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const u = await getUser(g.email);
  if (!u) return NextResponse.json({ error: "Cont inexistent" }, { status: 404 });
  const rl = consume(`acct:${u.email}`, 15, 10 * 60_000); // operații sensibile: max. 15 / 10 min
  if (!rl.ok) return tooMany(rl.retryAfter);

  const b = (await req.json().catch(() => null)) as { action?: unknown; code?: unknown; password?: unknown } | null;
  const action = typeof b?.action === "string" ? b.action : "";
  const code = typeof b?.code === "string" ? b.code.slice(0, 40) : "";
  const password = typeof b?.password === "string" ? b.password.slice(0, 200) : "";
  if (!accountsPersistent()) return NextResponse.json({ error: "2FA are nevoie de baza de date (DATABASE_URL) ca să se păstreze." }, { status: 409 });

  if (action === "setup") {
    if (u.totpEnabled) return NextResponse.json({ error: "2FA este deja activat." }, { status: 409 });
    return NextResponse.json(await beginSetup(u), { headers: { "Cache-Control": "no-store" } });
  }
  if (action === "enable") {
    if (u.totpEnabled) return NextResponse.json({ error: "2FA este deja activat." }, { status: 409 });
    const codes = await enableTotp(u, code);
    if (!codes) return NextResponse.json({ error: "Cod incorect. Verifică ora telefonului și încearcă din nou cu codul curent." }, { status: 400 });
    return NextResponse.json({ ok: true, recoveryCodes: codes, status: statusOf(u) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (!u.totpEnabled) return NextResponse.json({ error: "2FA nu este activat." }, { status: 409 });
  if (action === "regen") {
    if (!(await checkSecondFactor(u, code))) return NextResponse.json({ error: "Cod incorect." }, { status: 401 });
    return NextResponse.json({ ok: true, recoveryCodes: await regenerateRecovery(u), status: statusOf(u) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (action === "disable") {
    // dezactivarea cere ȘI parola ȘI un cod: o sesiune furată singură nu poate opri protecția
    if (!(await passwordMatches(u, password))) return NextResponse.json({ error: "Parolă incorectă." }, { status: 401 });
    if (!(await checkSecondFactor(u, code))) return NextResponse.json({ error: "Cod incorect." }, { status: 401 });
    const v = await disableTotp(u);
    const res = NextResponse.json({ ok: true, status: statusOf(u) });
    await attachSession(res, req, u.email, v); // sesiunea curentă rămâne; celelalte sunt invalidate
    return res;
  }
  return NextResponse.json({ error: "Acțiune necunoscută" }, { status: 400 });
}
