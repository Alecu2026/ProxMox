import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { POWER_LABEL, type PowerAction } from "@/lib/maintenance";
import { powerAction } from "@/lib/monitor";

/** POST {id, action: "start"|"shutdown"|"stop"|"reboot"} */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { id?: unknown; action?: unknown } | null;
  if (typeof b?.id !== "string" || typeof b.action !== "string" || !(b.action in POWER_LABEL)) return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  const r = await powerAction(b.id, b.action as PowerAction, g.email);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status });
}
