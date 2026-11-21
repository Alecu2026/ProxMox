import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { incidentAction, listIncidents } from "@/lib/store";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  return NextResponse.json({ incidents: listIncidents() }, { headers: { "Cache-Control": "no-store" } });
}

/** POST {action: ack|unack|delete|clearResolved|saveEvent, id?, eventId?} */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => ({}))) as { action?: string; id?: string; eventId?: number };
  const ok = incidentAction(String(b.action), typeof b.id === "string" ? b.id : undefined, typeof b.eventId === "number" ? b.eventId : undefined);
  return NextResponse.json({ ok }, { status: ok ? 200 : 400 });
}
