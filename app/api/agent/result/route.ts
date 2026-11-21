import type { NextRequest } from "next/server";
import { authAgent, ensureAgentsLoaded, submitResult } from "@/lib/agents";
import { consume } from "@/lib/ratelimit";

const dec = (s: string | null) => {
  try {
    // base64 „sigur pentru formular”: - _ . → + / = (agentul trimite așa)
    return Buffer.from((s ?? "").replace(/-/g, "+").replace(/_/g, "/").replace(/[.]/g, "="), "base64").toString("utf8");
  } catch {
    return "";
  }
};

export async function POST(req: NextRequest) {
  await ensureAgentsLoaded();
  const rt = authAgent(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null);
  if (!rt) return new Response("unauthorized\n", { status: 401 });
  const rl = consume(`agent:res:${rt.rec.seq}`, 300, 60_000);
  if (!rl.ok) return new Response("prea multe cereri\n", { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const text = await req.text();
  if (text.length > 400_000) return new Response("prea mare\n", { status: 413 });
  const p = new URLSearchParams(text);
  const id = p.get("id") ?? "";
  if (!/^[0-9a-f]{8,32}$/.test(id)) return new Response("id invalid\n", { status: 400 });
  const exit = Number(p.get("exit"));
  const ok = submitResult(rt, id, {
    exitcode: Number.isFinite(exit) ? exit : null,
    stdout: dec(p.get("out")),
    stderr: dec(p.get("err")),
    truncated: p.get("trunc") === "1",
    durationMs: Number(p.get("ms")) || 0,
  });
  return new Response(ok ? "ok\n" : "necunoscut\n", { status: ok ? 200 : 404 });
}
