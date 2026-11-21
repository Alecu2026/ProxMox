import type { NextRequest } from "next/server";
import { authAgent, ensureAgentsLoaded, pollCommands } from "@/lib/agents";
import { consume } from "@/lib/ratelimit";

/** Long-poll: cererea rămâne deschisă până apare o comandă (max. 25 s), apoi agentul o reia. */
export async function POST(req: NextRequest) {
  await ensureAgentsLoaded();
  const rt = authAgent(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null);
  if (!rt) return new Response("unauthorized\n", { status: 401 });
  const rl = consume(`agent:poll:${rt.rec.seq}`, 90, 60_000); // long-poll de ~25 s → 2-3 cereri/min în mod normal
  if (!rl.ok) return new Response("prea multe cereri\n", { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const body = await pollCommands(rt, 25_000, req.signal);
  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
