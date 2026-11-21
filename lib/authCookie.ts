import "server-only";
import type { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_TTL_MS, signSession } from "./session";

/** Pune cookie-ul de sesiune (HttpOnly, SameSite=Lax, Secure când conexiunea e HTTPS, inclusiv în spatele unui reverse proxy). */
export async function attachSession(res: NextResponse, req: NextRequest, email: string, version: number): Promise<void> {
  const https = req.nextUrl.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  res.cookies.set(SESSION_COOKIE, await signSession(email, version), { httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: SESSION_TTL_MS / 1000 });
}
