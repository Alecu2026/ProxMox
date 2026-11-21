import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { refreshNow } from "@/lib/monitor";

/** POST {id?} — „Reverifică acum”: citire imediată (și recitește partițiile/agentul mașinii date). */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => ({}))) as { id?: unknown };
  refreshNow(typeof b.id === "string" ? b.id : undefined);
  return NextResponse.json({ ok: true });
}
