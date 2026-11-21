import type { NextRequest } from "next/server";
import { renderAgentScript } from "@/lib/agentFiles";
import { clientIp, consume, tooMany } from "@/lib/ratelimit";

/** Agentul (public: nu conține secrete; comenzile permise sunt cele din catalog). */
export async function GET(req: NextRequest) {
  const rl = consume(`script:ip:${clientIp(req.headers)}`, 60, 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  return new Response(await renderAgentScript(), { headers: { "content-type": "text/x-shellscript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
