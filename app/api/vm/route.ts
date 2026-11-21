import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { detailJson } from "@/lib/store";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const json = detailJson(req.nextUrl.searchParams.get("id") ?? "");
  if (!json) return NextResponse.json({ error: "Nu există" }, { status: 404 });
  return new Response(json, { headers: { "content-type": "application/json", "Cache-Control": "no-store" } });
}
