import { NextResponse, type NextRequest } from "next/server";
import { changePassword, checkSecondFactor, getUser, passwordMatches } from "@/lib/accounts";
import { attachSession } from "@/lib/authCookie";
import { guard, isDenied } from "@/lib/guard";
import { consume, tooMany } from "@/lib/ratelimit";

/** POST {current, next, code?} — schimbă parola; celelalte sesiuni sunt invalidate. Dacă ai 2FA, cere și un cod. */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const u = await getUser(g.email);
  if (!u) return NextResponse.json({ error: "Cont inexistent" }, { status: 404 });
  const rl = consume(`acct:${u.email}`, 15, 10 * 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);

  const b = (await req.json().catch(() => null)) as { current?: unknown; next?: unknown; code?: unknown } | null;
  const current = typeof b?.current === "string" ? b.current : "";
  const next = typeof b?.next === "string" ? b.next : "";
  const code = typeof b?.code === "string" ? b.code.slice(0, 40) : "";
  if (!next || next.length > 200) return NextResponse.json({ error: "Parola nouă lipsește sau e prea lungă." }, { status: 400 });
  if (next === current) return NextResponse.json({ error: "Parola nouă trebuie să fie diferită de cea veche." }, { status: 400 });
  if (!(await passwordMatches(u, current))) return NextResponse.json({ error: "Parola actuală e incorectă." }, { status: 401 });
  if (u.totpEnabled && !(await checkSecondFactor(u, code))) return NextResponse.json({ error: "Codul 2FA e incorect.", need2fa: true }, { status: 401 });
  const v = await changePassword(u, next);
  const res = NextResponse.json({ ok: true });
  await attachSession(res, req, u.email, v);
  return res;
}
