import { NextResponse, type NextRequest } from "next/server";
import { createEnrollment, ensureAgentsLoaded, listAgentRecords, removeAgent } from "@/lib/agents";
import { guard, isDenied } from "@/lib/guard";
import { dropEntity } from "@/lib/monitor";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  await ensureAgentsLoaded();
  return NextResponse.json({ agents: listAgentRecords() }, { headers: { "Cache-Control": "no-store" } });
}

/** POST {name} → cod de înregistrare de unică folosință (15 min) pentru o mașină nouă */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  await ensureAgentsLoaded();
  const b = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const r = createEnrollment(typeof b?.name === "string" ? b.name.trim() : "", g.email);
  return "error" in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r);
}

/** DELETE {id} → elimină mașina (tokenul ei încetează să mai funcționeze) */
export async function DELETE(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  await ensureAgentsLoaded();
  const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
  const seq = typeof b?.id === "number" ? b.id : NaN;
  if (!Number.isInteger(seq) || !(await removeAgent(seq))) return NextResponse.json({ error: "Mașina nu există." }, { status: 404 });
  dropEntity(`agents:qemu:${seq}`);
  return NextResponse.json({ ok: true });
}
