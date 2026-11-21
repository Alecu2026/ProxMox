import type { NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { buildProblems } from "@/lib/problems";
import { ensureHydrated, store } from "@/lib/store";

// JSON-ul se construiește o singură dată pe versiune (rev) și pe filtru, indiferent câți clienți îl cer.
const g = globalThis as unknown as { __pvProblemsCache?: { rev: number; byKey: Map<string, string> } };

export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isDenied(auth)) return auth;
  await Promise.race([ensureHydrated(), new Promise((r) => setTimeout(r, 1500).unref?.())]);
  const rev = store().rev;
  const cache = (g.__pvProblemsCache ??= { rev: -1, byKey: new Map() });
  if (cache.rev !== rev) {
    cache.rev = rev;
    cache.byKey.clear();
  }
  const key = req.nextUrl.searchParams.get("entityId") ?? "";
  let json = cache.byKey.get(key);
  if (!json) {
    json = JSON.stringify(buildProblems(key || undefined));
    cache.byKey.set(key, json);
  }
  return new Response(json, { headers: { "content-type": "application/json", "Cache-Control": "no-store" } });
}
