import type { NextRequest } from "next/server";
import { authAgent, ensureAgentsLoaded, ingestReport } from "@/lib/agents";
import { startMonitor } from "@/lib/monitor";
import { consume } from "@/lib/ratelimit";

const bearer = (req: NextRequest) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;

export async function POST(req: NextRequest) {
  startMonitor();
  await ensureAgentsLoaded();
  const rt = authAgent(bearer(req));
  if (!rt) return new Response("unauthorized\n", { status: 401 });
  const rl = consume(`agent:rep:${rt.rec.seq}`, 120, 60_000); // normal: ~6 rapoarte/min; 120 lasă loc pentru intervale scurte
  if (!rl.ok) return new Response("prea multe cereri\n", { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const text = await req.text();
  if (text.length > 300_000) return new Response("prea mare\n", { status: 413 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const r = await ingestReport(rt, text, ip);
  return new Response(`ok\ninterval\t${r.interval}\n`, { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
