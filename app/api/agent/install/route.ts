import type { NextRequest } from "next/server";
import { isEnrollmentCodeValid } from "@/lib/agents";
import { renderInstaller } from "@/lib/agentFiles";
import { clientIp, consume } from "@/lib/ratelimit";

const SERVER_RE = /^https?:\/\/([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(:\d{1,5})?$/;

/**
 * Scriptul UNIC de instalare (agentul e inclus în el). Adresa dashboard-ului se ia din parametrul `server`
 * (folosit de butonul „Descarcă scriptul”) sau, altfel, din cererea însăși — adică exact adresa pe care o poate folosi mașina.
 */
export async function GET(req: NextRequest) {
  const rl = consume(`install:ip:${clientIp(req.headers)}`, 60, 60_000);
  if (!rl.ok) return new Response('#!/bin/sh\necho "Prea multe cereri." >&2\nexit 1\n', { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const headers = { "content-type": "text/x-shellscript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const fail = (msg: string) => new Response(`#!/bin/sh\necho "${msg}" >&2\nexit 1\n`, { headers });
  if (!/^[0-9a-f]{24}$/.test(code)) return fail("Cod de înregistrare invalid.");
  if (!isEnrollmentCodeValid(code)) return fail("Codul de înregistrare a expirat sau a fost deja folosit. Generează unul nou din dashboard (Adaugă mașină).");

  let base = req.nextUrl.searchParams.get("server")?.replace(/\/+$/, "") ?? "";
  if (base) {
    if (!SERVER_RE.test(base)) return fail("Adresa dashboard-ului este invalidă.");
  } else {
    const proto = (req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "")).split(",")[0].trim();
    const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
    base = `${proto}://${host}`;
    if (!SERVER_RE.test(base)) return fail("Adresa dashboard-ului nu poate fi determinată.");
  }
  return new Response(await renderInstaller(base, code), { headers });
}
