import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { leaveDemo } from "@/lib/monitor";

/** POST {action:"leave"} — iese din modul demo (șterge datele simulate din memorie) */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (b?.action !== "leave") return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  leaveDemo();
  return NextResponse.json({ ok: true });
}
