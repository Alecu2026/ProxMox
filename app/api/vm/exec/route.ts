import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { execAction } from "@/lib/monitor";

/** POST {id, key}  — acțiune din catalog (comanda reală se ia pe server)
 *  POST {id, command} — comandă personalizată (rulează ca root în VM; UI cere confirmare) */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { id?: unknown; key?: unknown; arg?: unknown; command?: unknown } | null;
  if (typeof b?.id !== "string" || (typeof b.key !== "string" && typeof b.command !== "string")) return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  const r = await execAction(b.id, typeof b.key === "string" ? { key: b.key, arg: typeof b.arg === "string" ? b.arg : undefined } : { command: b.command as string }, g.email);
  return r.ok ? NextResponse.json({ ok: true, title: r.title, result: r.result }) : NextResponse.json({ error: r.error }, { status: r.status });
}
