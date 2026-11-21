import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { clearEvents } from "@/lib/store";

/** POST {action:"clear", entityId?} — șterge doar jurnalul; alertele și incidentele salvate rămân. */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => ({}))) as { action?: string; entityId?: string };
  if (b.action !== "clear") return NextResponse.json({ error: "Acțiune necunoscută" }, { status: 400 });
  const removed = clearEvents(typeof b.entityId === "string" ? b.entityId : undefined);
  return NextResponse.json({ ok: true, removed });
}
