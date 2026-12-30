import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { addSubscription, pushPublicKey, removeSubscription, sendTest, validSubscription } from "@/lib/push";

/** Cheia publică pentru abonarea browserului. */
export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  return NextResponse.json({ publicKey: await pushPublicKey().catch(() => null) });
}

/** Abonează acest dispozitiv; cu `test: true` trimite și o notificare de probă. */
export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { subscription?: unknown; test?: boolean } | null;
  if (!validSubscription(b?.subscription)) return NextResponse.json({ error: "Abonare invalidă" }, { status: 400 });
  await addSubscription(b.subscription, g.email);
  if (b.test) await sendTest(b.subscription.endpoint);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof b?.endpoint !== "string") return NextResponse.json({ error: "Lipsește endpoint" }, { status: 400 });
  await removeSubscription(b.endpoint);
  return NextResponse.json({ ok: true });
}
