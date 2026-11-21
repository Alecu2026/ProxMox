import type { NextRequest } from "next/server";
import { redeemEnrollment } from "@/lib/agents";
import { leaveDemo, startMonitor } from "@/lib/monitor";
import { clientIp, consume } from "@/lib/ratelimit";
import { store } from "@/lib/store";

// frână simplă împotriva ghicirii codurilor: max. 10 încercări greșite / 10 min / IP
const bad = new Map<string, { n: number; first: number }>();

export async function POST(req: NextRequest) {
  startMonitor();
  const ip = clientIp(req.headers);
  const rl = consume(`enroll:ip:${ip}`, 30, 10 * 60_000); // orice încercare, nu doar cele greșite
  if (!rl.ok) return new Response("prea multe încercări\n", { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const b = bad.get(ip);
  if (b && Date.now() - b.first < 600_000 && b.n >= 10) return new Response("prea multe încercări\n", { status: 429 });
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : "";
  const r = /^[0-9a-f]{24}$/.test(code) ? await redeemEnrollment(code) : ({ error: "Cod invalid.", status: 400 } as const);
  if ("error" in r) {
    const cur = b && Date.now() - b.first < 600_000 ? b : { n: 0, first: Date.now() };
    cur.n += 1;
    bad.set(ip, cur);
    return new Response(r.error + "\n", { status: r.status });
  }
  if (store().mode === "demo") leaveDemo(); // prima mașină reală: datele demo dispar
  return new Response(`NAME=${r.name}\nTOKEN=${r.token}\nSIGN_KEY=${r.signKey}\nINTERVAL=10\n`, { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
