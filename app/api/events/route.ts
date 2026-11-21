import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { listEvents } from "@/lib/store";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const limit = Math.min(4000, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 1000));
  const entityId = req.nextUrl.searchParams.get("entityId") || undefined;
  return NextResponse.json({ events: listEvents({ entityId, limit }) }, { headers: { "Cache-Control": "no-store" } });
}
