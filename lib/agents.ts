import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { dbConfigured, prisma } from "./db";
import type { ExecResult } from "./maintenance";
import type { AgentInfo, AgentProc, AgentRecord } from "./types";

/**
 * Mașini cu AGENT (push). Agentul (bash, pe VM) trimite periodic un raport și ține o conexiune long-poll deschisă
 * ca să primească comenzi. Conexiunile pornesc mereu din VM spre dashboard (merg prin NAT/firewall).
 *
 *  - autentificare raport/poll/rezultat: token (în DB doar hash-ul)
 *  - comenzile sunt semnate HMAC-SHA256 cu o cheie care NU circulă după înrolare: agentul verifică semnătura,
 *    expirarea și că comanda e din catalog (sau personalizată, doar dacă agentul permite) înainte să ruleze
 */

/* ───────────────────────────── criptare cheie de semnare (la repaus în DB) ───────────────────────────── */

function dbKey(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) throw new Error("AUTH_SECRET lipsește (min. 16 caractere)");
  return createHash("sha256").update(`pvmon-agent-key|${secret}`).digest();
}
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", dbKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
}
export function decrypt(enc: string): string {
  const [iv, tag, ct] = enc.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", dbKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** semnătura comenzii: HMAC-SHA256(cheie, "id|op|exp|comandă") în hex — aceeași formulă o verifică agentul cu openssl */
export function signCommand(signKey: string, id: string, op: string, exp: number, command: string): string {
  return createHmac("sha256", signKey).update(`${id}|${op}|${exp}|${command}`).digest("hex");
}

/* ───────────────────────────── stare în memorie ───────────────────────────── */

export interface AgentReport {
  version: string;
  hostname: string;
  os: string;
  kernel: string;
  boot: number | null;
  interval: number;
  cpus: number;
  cpu: number | null;
  load: [number, number, number] | null;
  mem: { total: number; available: number; swapTotal: number; swapFree: number } | null;
  net: { rx: number; tx: number } | null;
  disk: { read: number; write: number } | null;
  fs: Array<{ mount: string; type: string; total: number; used: number }>;
  procs: { cpu: AgentProc[]; mem: AgentProc[] };
  failed: string[];
  rebootRequired: boolean;
  customAllowed: boolean;
}
export interface AgentLog {
  ts: number;
  prio: number;
  unit: string;
  msg: string;
}
interface Command {
  id: string;
  op: "exec" | "reboot" | "shutdown";
  command: string;
  exp: number;
}
interface Pending {
  resolve: (r: ExecResult) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  started: number;
}
export interface AgentRt {
  rec: { id: string; seq: number; name: string; signKey: string; reported: boolean; createdAt: number };
  last: AgentReport | null;
  lastAt: number;
  queue: Command[];
  waiters: Set<() => void>;
  pending: Map<string, Pending>;
  seenLogs: Set<string>;
  newLogs: AgentLog[];
  lastIp: string | null;
}

interface Reg {
  loaded: Promise<void> | null;
  bySeq: Map<number, AgentRt>;
  byHash: Map<string, number>;
  codes: Map<string, { name: string; exp: number; by: string }>;
}
const g = globalThis as unknown as { __pvmonAgents?: Reg };
const R: Reg = (g.__pvmonAgents ??= { loaded: null, bySeq: new Map(), byHash: new Map(), codes: new Map() });

function mkRt(rec: AgentRt["rec"]): AgentRt {
  return { rec, last: null, lastAt: 0, queue: [], waiters: new Set(), pending: new Map(), seenLogs: new Set(), newLogs: [], lastIp: null };
}

export function ensureAgentsLoaded(): Promise<void> {
  if (!dbConfigured()) return Promise.resolve();
  R.loaded ??= (async () => {
    const rows = await prisma().pvAgent.findMany({ orderBy: { seq: "asc" } });
    for (const r of rows) {
      try {
        R.bySeq.set(r.seq, mkRt({ id: r.id, seq: r.seq, name: r.name, signKey: decrypt(r.signKeyEnc), reported: r.reported, createdAt: r.createdAt.getTime() }));
        R.byHash.set(r.tokenHash, r.seq);
      } catch (e) {
        console.error(`[pvmon] agent ${r.name}: cheia de semnare nu poate fi decriptată (AUTH_SECRET schimbat?) — înregistrează din nou mașina`, (e as Error).message);
      }
    }
  })().catch((e) => {
    R.loaded = null; // reîncearcă la următorul apel
    console.error("[pvmon] încărcarea agenților a eșuat:", (e as Error).message);
  });
  return R.loaded ?? Promise.resolve();
}

export const allAgents = (): AgentRt[] => [...R.bySeq.values()];
export const getAgent = (seq: number): AgentRt | undefined => R.bySeq.get(seq);
export const hasAgents = (): boolean => R.bySeq.size > 0;

/** Mașina e „online” dacă a trimis un raport recent (de 3 ori intervalul, minim 30 s). */
export function isOnline(rt: AgentRt, now = Date.now()): boolean {
  if (!rt.lastAt) return false;
  const interval = rt.last?.interval ?? 10;
  return now - rt.lastAt <= Math.max(30_000, interval * 3 * 1000);
}

/* ───────────────────────────── înrolare ───────────────────────────── */

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

export function createEnrollment(name: string, by: string): { code: string; expiresAt: number } | { error: string } {
  if (!dbConfigured()) return { error: "Agenții au nevoie de bază de date (DATABASE_URL) ca să-și păstreze înregistrarea." };
  if (!NAME_RE.test(name)) return { error: "Nume invalid: 1–40 de caractere (litere, cifre, spațiu, . _ -)." };
  const now = Date.now();
  for (const [c, v] of R.codes) if (v.exp < now) R.codes.delete(c);
  if (R.codes.size >= 30) return { error: "Prea multe înregistrări în așteptare; încearcă peste câteva minute." };
  for (const rt of R.bySeq.values()) if (rt.rec.name.toLowerCase() === name.toLowerCase()) return { error: `Există deja o mașină cu numele „${name}”.` };
  const code = randomBytes(12).toString("hex");
  const exp = now + 60 * 60_000; // 1 oră: timp să copiezi scriptul pe mașină
  R.codes.set(code, { name, exp, by });
  return { code, expiresAt: exp };
}

export function isEnrollmentCodeValid(code: string): boolean {
  const c = R.codes.get(code);
  return !!c && c.exp >= Date.now();
}

export async function redeemEnrollment(code: string): Promise<{ name: string; token: string; signKey: string; seq: number } | { error: string; status: number }> {
  await ensureAgentsLoaded();
  const c = R.codes.get(code);
  if (!c || c.exp < Date.now()) return { error: "Codul de înregistrare e invalid sau a expirat. Generează unul nou din dashboard.", status: 410 };
  R.codes.delete(code); // de unică folosință
  const token = randomBytes(32).toString("hex");
  const signKey = randomBytes(32).toString("hex");
  const db = prisma();
  let seq = Math.max(0, ...R.bySeq.keys()) + 1;
  let created = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    try {
      created = await db.pvAgent.create({ data: { seq, name: c.name, tokenHash: sha256(token), signKeyEnc: encrypt(signKey), createdBy: c.by } });
    } catch {
      const top = await db.pvAgent.findFirst({ orderBy: { seq: "desc" } });
      seq = (top?.seq ?? seq) + 1;
    }
  }
  if (!created) return { error: "Nu am putut salva mașina în baza de date.", status: 500 };
  R.bySeq.set(seq, mkRt({ id: created.id, seq, name: c.name, signKey, reported: false, createdAt: created.createdAt.getTime() }));
  R.byHash.set(sha256(token), seq);
  return { name: c.name, token, signKey, seq };
}

export async function removeAgent(seq: number): Promise<boolean> {
  const rt = R.bySeq.get(seq);
  if (!rt) return false;
  for (const [h, s] of R.byHash) if (s === seq) R.byHash.delete(h);
  R.bySeq.delete(seq);
  for (const p of rt.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error("Mașina a fost eliminată."));
  }
  rt.waiters.forEach((w) => w());
  await prisma().pvAgent.deleteMany({ where: { seq } });
  return true;
}

export function authAgent(token: string | null | undefined): AgentRt | null {
  if (!token || token.length < 32 || token.length > 200) return null;
  const h = sha256(token);
  const seq = R.byHash.get(h);
  if (seq == null) return null;
  const rt = R.bySeq.get(seq);
  if (!rt) return null;
  return rt; // căutare după hash-ul SHA-256 al unui token aleator de 256 de biți: nu există ce ghici prin timpi de comparație
}

/* ───────────────────────────── raport (text: „cheie<TAB>valori…”) ───────────────────────────── */

const num = (s: string | undefined): number | null => {
  if (s == null || s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const clean = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, n);

export function parseReport(text: string): { report: AgentReport; logs: AgentLog[] } {
  const r: AgentReport = {
    version: "?", hostname: "", os: "", kernel: "", boot: null, interval: 10, cpus: 1, cpu: null, load: null, mem: null, net: null, disk: null,
    fs: [], procs: { cpu: [], mem: [] }, failed: [], rebootRequired: false, customAllowed: false,
  };
  const logs: AgentLog[] = [];
  for (const raw of text.split("\n").slice(0, 600)) {
    const f = raw.replace(/\r$/, "").split("\t");
    const k = f[0];
    const v = f[1] ?? "";
    switch (k) {
      case "version": r.version = clean(v, 20); break;
      case "hostname": r.hostname = clean(v, 80); break;
      case "os": r.os = clean(v, 80); break;
      case "kernel": r.kernel = clean(v, 60); break;
      case "boot": r.boot = num(v); break;
      case "interval": r.interval = Math.min(300, Math.max(2, num(v) ?? 10)); break;
      case "cpus": r.cpus = Math.min(512, Math.max(1, Math.round(num(v) ?? 1))); break;
      case "cpu": r.cpu = Math.min(100, Math.max(0, num(v) ?? 0)); break;
      case "load": {
        const p = v.trim().split(/\s+/).map(Number);
        if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) r.load = [p[0], p[1], p[2]];
        break;
      }
      case "mem": {
        const p = v.trim().split(/\s+/).map(Number);
        if (p.length >= 2 && p.every(Number.isFinite)) r.mem = { total: p[0], available: p[1], swapTotal: p[2] ?? 0, swapFree: p[3] ?? 0 };
        break;
      }
      case "net": { const p = v.trim().split(/\s+/).map(Number); if (p.length >= 2 && p.every(Number.isFinite)) r.net = { rx: p[0], tx: p[1] }; break; }
      case "disk": { const p = v.trim().split(/\s+/).map(Number); if (p.length >= 2 && p.every(Number.isFinite)) r.disk = { read: p[0], write: p[1] }; break; }
      case "fs": {
        const total = num(f[3]);
        const used = num(f[4]);
        if (f[1] && total != null && total > 0 && used != null && r.fs.length < 64) r.fs.push({ mount: clean(f[1], 120), type: clean(f[2] ?? "", 20), total, used });
        break;
      }
      case "proc": {
        const kind = f[1] === "mem" ? "mem" : f[1] === "cpu" ? "cpu" : null;
        if (kind && r.procs[kind].length < 8) r.procs[kind].push({ pid: Math.round(num(f[2]) ?? 0), cpu: num(f[3]) ?? 0, mem: num(f[4]) ?? 0, name: clean(f[5] ?? "?", 40) });
        break;
      }
      case "failed": if (/^[A-Za-z0-9@_.:-]{1,120}$/.test(v) && r.failed.length < 40) r.failed.push(v); break;
      case "reboot": r.rebootRequired = v === "1"; break;
      case "caps": r.customAllowed = /custom=1/.test(v); break;
      case "log": {
        const ts = num(f[1]);
        if (ts != null && logs.length < 30) {
          let msg = "";
          try { msg = Buffer.from(f[4] ?? "", "base64").toString("utf8"); } catch { /* ignorat */ }
          logs.push({ ts: Math.round(ts * 1000), prio: Math.round(num(f[2]) ?? 3), unit: clean(f[3] ?? "", 60), msg: clean(msg, 400) });
        }
        break;
      }
    }
  }
  return { report: r, logs };
}

export async function ingestReport(rt: AgentRt, text: string, ip: string | null): Promise<AgentReport> {
  const { report, logs } = parseReport(text);
  rt.last = report;
  rt.lastAt = Date.now();
  rt.lastIp = ip;
  for (const l of logs) {
    const key = `${l.ts}|${createHash("md5").update(l.msg).digest("hex").slice(0, 10)}`;
    if (rt.seenLogs.has(key)) continue;
    rt.seenLogs.add(key);
    if (rt.seenLogs.size > 400) rt.seenLogs = new Set([...rt.seenLogs].slice(-200));
    if (rt.newLogs.length < 100) rt.newLogs.push(l);
  }
  if (!rt.rec.reported) {
    rt.rec.reported = true;
    void prisma().pvAgent.updateMany({ where: { seq: rt.rec.seq }, data: { reported: true } }).catch(() => {});
  }
  return report;
}

export function takeNewLogs(rt: AgentRt): AgentLog[] {
  const out = rt.newLogs;
  rt.newLogs = [];
  return out;
}

/* ───────────────────────────── comenzi (long-poll) ───────────────────────────── */

/** Livrează comenzile în așteptare; dacă nu sunt, ține cererea deschisă până la `waitMs`. */
export async function pollCommands(rt: AgentRt, waitMs: number, signal?: AbortSignal): Promise<string> {
  const render = () => {
    const now = Date.now();
    const lines = rt.queue.splice(0).filter((c) => c.exp > now).map((c) => `CMD\t${c.id}\t${c.op}\t${c.exp}\t${signCommand(rt.rec.signKey, c.id, c.op, c.exp, c.command)}\t${Buffer.from(c.command, "utf8").toString("base64")}`);
    return lines.length ? lines.join("\n") + "\n" : "";
  };
  if (rt.queue.length) return render();
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      rt.waiters.delete(done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, waitMs);
    t.unref?.();
    rt.waiters.add(done);
    signal?.addEventListener("abort", done);
  });
  return render();
}

export function submitResult(rt: AgentRt, id: string, res: { exitcode: number | null; stdout: string; stderr: string; truncated: boolean; durationMs: number }): boolean {
  const p = rt.pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  rt.pending.delete(id);
  p.resolve({ exitcode: res.exitcode, stdout: res.stdout, stderr: res.stderr, truncated: res.truncated, durationMs: res.durationMs || Date.now() - p.started });
  return true;
}

/** Trimite o comandă către agent și așteaptă rezultatul. */
export function runOnAgent(rt: AgentRt, op: Command["op"], command: string, timeoutSec: number): Promise<ExecResult> {
  if (!isOnline(rt)) return Promise.reject(new Error("Mașina nu a trimis date recent (offline?), deci comanda nu poate fi livrată."));
  const id = randomBytes(8).toString("hex");
  const exp = Date.now() + (timeoutSec + 60) * 1000;
  return new Promise<ExecResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      rt.pending.delete(id);
      rt.queue = rt.queue.filter((c) => c.id !== id);
      reject(new Error(`Agentul nu a răspuns în ${timeoutSec + 15}s. Verifică dacă serviciul pvmon-agent rulează pe mașină.`));
    }, (timeoutSec + 15) * 1000);
    timer.unref?.();
    rt.pending.set(id, { resolve, reject, timer, started: Date.now() });
    rt.queue.push({ id, op, command, exp });
    rt.waiters.forEach((w) => w());
  });
}

/* ───────────────────────────── vizualizări pentru UI ───────────────────────────── */

export function agentInfoOf(rt: AgentRt): AgentInfo | null {
  const l = rt.last;
  if (!l) return null;
  return {
    version: l.version, hostname: l.hostname, os: l.os, kernel: l.kernel, ip: rt.lastIp, load: l.load, cpus: l.cpus,
    memAvailable: l.mem?.available ?? null, swapUsed: l.mem ? Math.max(0, l.mem.swapTotal - l.mem.swapFree) : null, swapTotal: l.mem?.swapTotal ?? null,
    boot: l.boot, rebootRequired: l.rebootRequired, customAllowed: l.customAllowed, failedUnits: l.failed,
    topCpu: l.procs.cpu.slice(0, 5), topMem: l.procs.mem.slice(0, 5), lastReport: rt.lastAt, interval: l.interval,
  };
}

export function listAgentRecords(): AgentRecord[] {
  const now = Date.now();
  return allAgents().map((rt) => ({
    id: rt.rec.seq,
    name: rt.rec.name,
    status: !rt.rec.reported ? "pending" : isOnline(rt, now) ? "online" : "offline",
    lastSeen: rt.lastAt || null,
    version: rt.last?.version ?? null,
    os: rt.last?.os ?? null,
    hostname: rt.last?.hostname ?? null,
    createdAt: rt.rec.createdAt,
  }));
}
