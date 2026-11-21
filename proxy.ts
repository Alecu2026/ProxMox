import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "./lib/session";

/** Poartă de autentificare: fără sesiune validă → /login (pagini) sau 401 (API). */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const email = (await verifySession(request.cookies.get(SESSION_COOKIE)?.value))?.email;

  if (pathname === "/login") {
    // deja autentificat → direct în dashboard
    return email ? NextResponse.redirect(new URL("/", request.url)) : NextResponse.next();
  }
  if (pathname.startsWith("/api/auth/")) return NextResponse.next();
  // agenții se autentifică singuri (token + comenzi semnate); scriptul de instalare/agentul sunt publice
  if (pathname.startsWith("/api/agent/")) return NextResponse.next();
  if (email) return NextResponse.next();

  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Neautentificat" }, { status: 401 });
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  // fișierele PWA trebuie să fie publice (altfel browserul primește pagina de login în loc de manifest / service worker și nu se poate instala)
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|offline.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
