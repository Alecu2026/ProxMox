import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { ackAlert } from "@/lib/store";

/** POST {action: ack|unack, key | "all", entityId?} */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => ({}))) as { action?: string; key?: string; entityId?: string };
  if ((b.action !== "ack" && b.action !== "unack") || typeof b.key !== "string") return NextResponse.json({ error: "Cerere invalidă" }, { status: 400 });
  ackAlert(b.key, typeof b.entityId === "string" ? b.entityId : undefined, b.action === "ack");
  return NextResponse.json({ ok: true });
}
