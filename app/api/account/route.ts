import { NextResponse, type NextRequest } from "next/server";
import { getUser, statusOf } from "@/lib/accounts";
import { guard, isDenied } from "@/lib/guard";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const u = await getUser(g.email);
  if (!u) return NextResponse.json({ error: "Cont inexistent" }, { status: 404 });
  return NextResponse.json(statusOf(u), { headers: { "Cache-Control": "no-store" } });
}
