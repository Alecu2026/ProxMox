import type { NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { ensureHydrated, stateJson } from "@/lib/store";

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  await Promise.race([ensureHydrated(), new Promise((r) => setTimeout(r, 1500).unref?.())]);
  return new Response(stateJson(), { headers: { "content-type": "application/json", "Cache-Control": "no-store" } });
}
