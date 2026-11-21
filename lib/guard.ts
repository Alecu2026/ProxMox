import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { startMonitor } from "./monitor";
import { consume, tooMany } from "./ratelimit";
import { SESSION_COOKIE, verifySession } from "./session";
import { store } from "./store";

/**
 * Verificare în fiecare route handler (proxy.ts nu e suficient ca unică barieră):
 *  - sesiune validă, cu versiunea curentă a contului (schimbarea parolei / dezactivarea 2FA o invalidează pe cele vechi)
 *  - rate limiting: 900 cereri/min per cont (citiri) și 120/min pentru metode care modifică date
 *  - pentru metode care modifică date: Origin (dacă există) trebuie să fie același host (apărare CSRF)
 * Pornește și monitorul (idempotent) ca plasă de siguranță dacă instrumentation nu a rulat.
 */
export async function guard(req: NextRequest): Promise<{ email: string } | NextResponse> {
  startMonitor();
  const sess = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!sess) return NextResponse.json({ error: "Neautentificat" }, { status: 401 });

  const s = store();
  if (s.hydrated) {
    const u = s.users.get(sess.email);
    if (!u || u.tokenVersion !== sess.v) return NextResponse.json({ error: "Sesiune invalidată. Autentifică-te din nou." }, { status: 401 });
  }

  const mutating = req.method !== "GET" && req.method !== "HEAD";
  const rl = consume(`api:${sess.email}`, 900, 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter, "Prea multe cereri. Încetinește.") as unknown as NextResponse;
  if (mutating) {
    const m = consume(`mut:${sess.email}`, 120, 60_000);
    if (!m.ok) return tooMany(m.retryAfter, "Prea multe acțiuni într-un minut. Încetinește.") as unknown as NextResponse;
    const origin = req.headers.get("origin");
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.get("host")) return NextResponse.json({ error: "Origine interzisă" }, { status: 403 });
      } catch {
        return NextResponse.json({ error: "Origine invalidă" }, { status: 403 });
      }
    }
  }
  return { email: sess.email };
}

export const isDenied = (r: { email: string } | NextResponse): r is NextResponse => r instanceof Response;
