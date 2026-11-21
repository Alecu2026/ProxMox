// Rate limiting în memorie (un singur proces). Fereastră fixă per cheie; curățare periodică.
// Folosit la: login, 2FA, schimbare parolă, API autentificat, endpoint-urile agenților.

interface Bucket {
  n: number;
  reset: number;
}
const g = globalThis as unknown as { __pvmonRl?: Map<string, Bucket> };
const B: Map<string, Bucket> = (g.__pvmonRl ??= new Map());

export interface RlResult {
  ok: boolean;
  remaining: number;
  /** secunde până se resetează fereastra (pentru antetul Retry-After) */
  retryAfter: number;
}

function sweep(now: number) {
  if (B.size < 5000) return;
  for (const [k, v] of B) if (v.reset <= now) B.delete(k);
  if (B.size > 20000) B.clear(); // plasă de siguranță împotriva umplerii memoriei
}

/** Consumă o încercare. ok=false când limita ferestrei a fost depășită. */
export function consume(key: string, max: number, windowMs: number): RlResult {
  const now = Date.now();
  sweep(now);
  let b = B.get(key);
  if (!b || b.reset <= now) {
    b = { n: 0, reset: now + windowMs };
    B.set(key, b);
  }
  b.n += 1;
  return { ok: b.n <= max, remaining: Math.max(0, max - b.n), retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) };
}

/** Citește fără să consume (ex. „e deja blocat?”). */
export function peek(key: string, max: number): RlResult {
  const now = Date.now();
  const b = B.get(key);
  if (!b || b.reset <= now) return { ok: true, remaining: max, retryAfter: 0 };
  return { ok: b.n < max, remaining: Math.max(0, max - b.n), retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) };
}

export function reset(key: string): void {
  B.delete(key);
}

export function clientIp(headers: Headers): string {
  // în spatele Caddy, x-forwarded-for conține IP-ul real al clientului
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "local";
}

/** Răspuns standard 429 cu Retry-After. */
export function tooMany(retryAfter: number, message = "Prea multe încercări. Reîncearcă mai târziu."): Response {
  return new Response(JSON.stringify({ error: message, retryAfter }), {
    status: 429,
    headers: { "content-type": "application/json", "Retry-After": String(retryAfter), "Cache-Control": "no-store" },
  });
}
