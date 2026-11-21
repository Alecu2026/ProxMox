import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { enableAgent } from "@/lib/monitor";

/** POST {id, action: "enable-agent"} — activează QEMU guest agent în configurația VM (în Proxmox). */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { id?: unknown; action?: unknown } | null;
  if (typeof b?.id !== "string" || b.action !== "enable-agent") return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  const r = await enableAgent(b.id, g.email);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status });
}
