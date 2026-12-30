import "server-only";
import { createHash } from "node:crypto";
import webpush from "web-push";
import { decrypt, encrypt } from "./agents";
import { dbConfigured, prisma } from "./db";
import { SEV_RANK, type LogEvent, type Severity } from "./types";

/**
 * Web Push: notificări pe telefon/PC și când aplicația e închisă.
 * Cheile VAPID se generează singure la prima folosire și se păstrează în pvmon_settings (cea privată, criptată cu AUTH_SECRET).
 * NOTIFY_MIN_LEVEL (implicit: error) stabilește de la ce severitate se trimite.
 */
const SUBJECT = process.env.PUSH_SUBJECT || "https://proxmox.dns.scada.md";
const REPEAT_MS = 60 * 60_000; // aceeași problemă (mașină + regulă) nu sună din nou timp de o oră, decât dacă se agravează
const BATCH_MS = 4_000;
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
interface Payload {
  title: string;
  body: string;
  tag: string;
  url: string;
}

const g = globalThis as unknown as { __pvmonPush?: { keys: Promise<{ publicKey: string; privateKey: string }> | null; sent: Map<string, { at: number; rank: number }>; queue: LogEvent[]; timer: NodeJS.Timeout | null } };
const P = (g.__pvmonPush ??= { keys: null, sent: new Map(), queue: [] as LogEvent[], timer: null });

const idOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");

async function loadKeys() {
  const db = prisma();
  const read = async () => {
    const row = await db.pvSettings.findUnique({ where: { id: "vapid" } });
    const d = row?.data as { publicKey: string; privateKeyEnc: string } | undefined;
    return d ? { publicKey: d.publicKey, privateKey: decrypt(d.privateKeyEnc) } : null;
  };
  const found = await read();
  if (found) return found;
  const k = webpush.generateVAPIDKeys();
  try {
    await db.pvSettings.create({ data: { id: "vapid", data: { publicKey: k.publicKey, privateKeyEnc: encrypt(k.privateKey) } } });
    return k;
  } catch {
    const again = await read(); // alt proces a creat-o între timp
    if (again) return again;
    throw new Error("Nu pot salva cheile de notificare");
  }
}

function vapidKeys() {
  return (P.keys ??= loadKeys().catch((e) => {
    P.keys = null;
    throw e;
  }));
}

export async function pushPublicKey(): Promise<string | null> {
  if (!dbConfigured()) return null;
  return (await vapidKeys()).publicKey;
}

/** Acceptăm doar adresele serviciilor de push ale browserelor (altfel serverul ar putea fi pus să apeleze orice URL). */
export function validSubscription(s: unknown): s is PushSubscriptionInput {
  const x = s as PushSubscriptionInput | null;
  if (!x || typeof x.endpoint !== "string" || x.endpoint.length > 2000 || typeof x.keys?.p256dh !== "string" || typeof x.keys?.auth !== "string") return false;
  if (x.keys.p256dh.length > 200 || x.keys.auth.length > 100) return false;
  try {
    const u = new URL(x.endpoint);
    return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

async function send(rows: Array<{ id: string; endpoint: string; p256dh: string; auth: string }>, payloads: Payload[]) {
  const { publicKey, privateKey } = await vapidKeys();
  await Promise.all(
    rows.map(async (r) => {
      for (const p of payloads) {
        try {
          await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify(p), {
            TTL: 3600,
            urgency: "high",
            timeout: 8000,
            vapidDetails: { subject: SUBJECT, publicKey, privateKey },
          });
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            await prisma().pvPush.deleteMany({ where: { id: r.id } }); // dispozitivul s-a dezabonat
            return;
          }
          console.error("[pvmon] push eșuat:", code ?? (e as Error).message);
        }
      }
    }),
  );
}

export async function addSubscription(sub: PushSubscriptionInput, email: string): Promise<void> {
  const id = idOf(sub.endpoint);
  const data = { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, email };
  await prisma().pvPush.upsert({ where: { id }, create: { id, ...data }, update: data });
}

export async function removeSubscription(endpoint: string): Promise<void> {
  await prisma().pvPush.deleteMany({ where: { id: idOf(endpoint) } });
}

export async function sendTest(endpoint: string): Promise<void> {
  const rows = await prisma().pvPush.findMany({ where: { id: idOf(endpoint) } });
  await send(rows, [{ title: "Notificările funcționează", body: "Primești alertele și când aplicația e închisă. Aceasta e o notificare de test.", tag: "pvmon-test", url: "/" }]);
}

const icon = (s: Severity) => (s === "critical" ? "🔴" : s === "error" ? "🟠" : s === "warning" ? "⚠️" : "ℹ️");

async function flush() {
  P.timer = null;
  const events = P.queue.splice(0);
  if (!events.length) return;
  const rows = await prisma().pvPush.findMany();
  if (!rows.length) return;
  events.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity]);
  const payloads: Payload[] =
    events.length > 3
      ? [{ title: `${icon(events[0].severity)} ${events.length} alerte noi`, body: events.slice(0, 4).map((e) => `${e.entityName}: ${e.message}`).join("\n"), tag: "pvmon-batch", url: "/" }]
      : events.map((e) => ({ title: `${e.type === "resolved" ? "✅" : icon(e.severity)} ${e.entityName}`, body: e.message, tag: `pvmon-${e.entityId}-${e.rule}`, url: `/#vm=${encodeURIComponent(e.entityId)}` }));
  await send(rows, payloads);
}

/** Apelat pentru fiecare eveniment nou; grupează avalanșele într-o singură notificare. */
export function notifyPush(ev: LogEvent, importantResolved = false): void {
  // doar instanța de producție trimite, ca un `npm run dev` pe aceeași bază să nu dubleze notificările
  if (process.env.NODE_ENV !== "production" || !dbConfigured()) return;
  const min = (process.env.NOTIFY_MIN_LEVEL as Severity) in SEV_RANK ? (process.env.NOTIFY_MIN_LEVEL as Severity) : "error";
  if (ev.type === "resolved") {
    if (!importantResolved) return;
  } else {
    if (SEV_RANK[ev.severity] < SEV_RANK[min]) return;
    const key = `${ev.entityId}|${ev.rule}`;
    const last = P.sent.get(key);
    if (last && Date.now() - last.at < REPEAT_MS && SEV_RANK[ev.severity] <= last.rank) return;
    P.sent.set(key, { at: Date.now(), rank: SEV_RANK[ev.severity] });
  }
  P.queue.push(ev);
  P.timer ??= setTimeout(() => void flush().catch((e) => console.error("[pvmon] push eșuat:", (e as Error).message)), BATCH_MS);
}
