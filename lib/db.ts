import "server-only";
import { PrismaClient } from "@prisma/client";

/**
 * MongoDB prin Prisma. Aplicația folosește EXCLUSIV modelele din prisma/schema.prisma
 * (colecții `pvmon_*`) — nu citește și nu modifică alte colecții din baza de date.
 *
 * Scrierile sunt „write-behind”: UI-ul și API-ul răspund din memorie, iar aici se scrie în fundal,
 * în ordine, cu coalescență pe cheie (ultima valoare câștigă) și reîncercări la erori de rețea.
 */
const g = globalThis as unknown as { __pvmonPrisma?: PrismaClient };

export function dbConfigured(): boolean {
  return !!process.env.DATABASE_URL;
}

export function prisma(): PrismaClient {
  return (g.__pvmonPrisma ??= new PrismaClient({ log: ["error"] }));
}

export type Job = (db: PrismaClient) => Promise<unknown>;
interface Item {
  job: Job;
  attempts: number;
  key?: string;
}
export interface EventRow {
  seq: number;
  ts: number;
  entityId: string;
  entityName: string;
  type: string;
  severity: string;
  rule: string;
  message: string;
  detail: string | null;
  value: number | null;
}

interface QueueState {
  items: Item[];
  keyed: Map<string, Item>;
  batch: { item: Item; rows: EventRow[] } | null;
  timer: NodeJS.Timeout | null;
  flushing: boolean;
  failures: number;
  lastError: string | null;
}
const gq = globalThis as unknown as { __pvmonQueue?: QueueState };
const Q: QueueState = (gq.__pvmonQueue ??= { items: [], keyed: new Map(), batch: null, timer: null, flushing: false, failures: 0, lastError: null });

function schedule() {
  if (Q.timer) return;
  const delay = Q.failures ? Math.min(30_000, 1500 * 2 ** Q.failures) : 1500;
  Q.timer = setTimeout(() => void flush(), delay);
  Q.timer.unref?.();
}

/**
 * @param key      cu aceeași cheie, o scriere încă neexecutată e înlocuită (ex. upsert-uri repetate pe aceeași resursă)
 * @param barrier  închide lotul curent de evenimente (ex. ștergere jurnal): evenimentele următoare se scriu DUPĂ
 */
export function enqueue(job: Job, opts: { key?: string; barrier?: boolean } = {}): void {
  if (!dbConfigured()) return;
  if (opts.barrier) Q.batch = null;
  if (opts.key) {
    const ex = Q.keyed.get(opts.key);
    if (ex) {
      ex.job = job;
      return schedule();
    }
  }
  const item: Item = { job, attempts: 0, key: opts.key };
  Q.items.push(item);
  if (opts.key) Q.keyed.set(opts.key, item);
  if (Q.items.length > 5000) Q.items.splice(0, Q.items.length - 5000); // protecție de memorie dacă DB e picat mult timp
  schedule();
}

/** Evenimentele se grupează într-un singur createMany. */
export function enqueueEvent(row: EventRow): void {
  if (!dbConfigured()) return;
  if (!Q.batch) {
    const rows: EventRow[] = [];
    const item: Item = { job: (db) => db.pvEvent.createMany({ data: rows }), attempts: 0 };
    Q.items.push(item);
    Q.batch = { item, rows };
  }
  Q.batch.rows.push(row);
  schedule();
}

export async function flush(): Promise<void> {
  if (Q.flushing) return;
  if (Q.timer) clearTimeout(Q.timer);
  Q.timer = null;
  Q.flushing = true;
  try {
    while (Q.items.length) {
      const item = Q.items[0];
      if (item.key && Q.keyed.get(item.key) === item) Q.keyed.delete(item.key);
      if (Q.batch?.item === item) Q.batch = null;
      try {
        await item.job(prisma());
        Q.items.shift();
        Q.failures = 0;
        Q.lastError = null;
      } catch (e) {
        item.attempts += 1;
        Q.lastError = String((e as Error)?.message ?? e).split("\n").slice(-3).join(" ").slice(0, 300);
        if (item.attempts >= 4) {
          Q.items.shift(); // „otravă”: nu blocăm restul cozii
          console.error("[pvmon] scriere abandonată după 4 încercări:", Q.lastError);
        } else {
          Q.failures = Math.min(Q.failures + 1, 5);
          console.error("[pvmon] scriere MongoDB eșuată, reîncerc:", Q.lastError);
          break;
        }
      }
    }
  } finally {
    Q.flushing = false;
    if (Q.items.length) schedule();
  }
}

export function dbStatus() {
  return { configured: dbConfigured(), failures: Q.failures, lastError: Q.lastError, pending: Q.items.length };
}
