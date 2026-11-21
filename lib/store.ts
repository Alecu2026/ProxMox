import "server-only";
import type { Prisma } from "@prisma/client";
import { dbConfigured, dbStatus, enqueue as rawEnqueue, enqueueEvent, prisma, type Job } from "./db";
import { hashPassword } from "./password";
import { agentInfoOf, getAgent } from "./agents";
import { notifyExternal } from "./notify";
import {
  DEFAULT_SETTINGS,
  SEV_RANK,
  type ActiveAlert,
  type DetailResponse,
  type Entity,
  type EntitySummary,
  type FsInfo,
  type History,
  type Incident,
  type LastError,
  type LogEvent,
  type PowerState,
  type ServerStatus,
  type Settings,
  type Severity,
  type StateResponse,
  type TaskInfo,
  type AgentState,
} from "./types";

/* ────────────────────────────── tipuri interne ────────────────────────────── */

export interface Meta {
  lastStatus?: PowerState;
  lastStateChange?: number | null;
  downSince?: number | null;
  lastError?: LastError | null;
  lastRead?: number;
  /** moment până la care o oprire a fost cerută din dashboard (nu o tratăm ca „cădere”) */
  expectStopAt?: number;
  /** pornire cerută din dashboard (nu o tratăm ca „repornire singură”) */
  expectStartAt?: number;
  /** momentele (ultimele 24h) în care mașina a căzut/repornit neașteptat */
  restarts?: number[];
  rebootAt?: number | null;
  backupFailedAt?: number | null;
  backupFailMsg?: string | null;
}

export interface Runtime {
  cpuStreak: number;
  agentFails: number;
  fsAt: number;
  fs: FsInfo[];
  agent: AgentState;
  prev?: { t: number; netin: number; netout: number; diskread: number; diskwrite: number };
  tasks: TaskInfo[];
  missingSince?: number;
  agentLastOk?: number;
  lastUptime?: number;
}

export interface UserDoc {
  email: string;
  hash: string;
  totpEnabled: boolean;
  totpSecretEnc: string | null;
  totpPendingEnc: string | null;
  totpLastStep: number | null;
  /** hash-uri SHA-256 ale codurilor de recuperare rămase */
  recovery: string[];
  tokenVersion: number;
}

type UserRow = { email: string; hash: string; totpEnabled: boolean | null; totpSecretEnc: string | null; totpPendingEnc: string | null; totpLastStep: number | null; recoveryHashes: string | null; tokenVersion: number | null };
export const userFromRow = (u: UserRow): UserDoc => ({
  email: u.email, hash: u.hash, totpEnabled: !!u.totpEnabled && !!u.totpSecretEnc, totpSecretEnc: u.totpSecretEnc, totpPendingEnc: u.totpPendingEnc,
  totpLastStep: u.totpLastStep, recovery: (u.recoveryHashes ?? "").split("\n").filter(Boolean), tokenVersion: u.tokenVersion ?? 0,
});
const newUser = (email: string, hash: string): UserDoc => ({ email, hash, totpEnabled: false, totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null, recovery: [], tokenVersion: 0 });

export interface Store {
  hydrated: boolean;
  hydrating: Promise<void> | null;
  hydrateError: string | null;
  configError: string | null;
  started: boolean;
  mode: "live" | "demo";
  pollIntervalMs: number;
  lastPollAt: number | null;
  settings: Settings;
  entities: Map<string, Entity>;
  rt: Map<string, Runtime>;
  hist: Map<string, History>;
  alerts: Map<string, ActiveAlert>;
  events: LogEvent[];
  incidents: Map<string, Incident>;
  openIncidentByKey: Map<string, string>;
  dirtyIncidents: Set<string>;
  meta: Map<string, Meta>;
  servers: Map<string, ServerStatus>;
  seenTasks: Set<string>;
  seenTasksDirty: boolean;
  pending: Map<string, NonNullable<Entity["pending"]>>;
  users: Map<string, UserDoc>;
  lastId: number;
  rev: number;
}

const g = globalThis as unknown as { __pvmonStore?: Store };

export function store(): Store {
  return (g.__pvmonStore ??= {
    hydrated: false,
    hydrating: null,
    hydrateError: null,
    configError: null,
    started: false,
    mode: "demo",
    pollIntervalMs: 10_000,
    lastPollAt: null,
    settings: structuredClone(DEFAULT_SETTINGS),
    entities: new Map(),
    rt: new Map(),
    hist: new Map(),
    alerts: new Map(),
    events: [],
    incidents: new Map(),
    openIncidentByKey: new Map(),
    dirtyIncidents: new Set(),
    meta: new Map(),
    servers: new Map(),
    seenTasks: new Set(),
    seenTasksDirty: false,
    pending: new Map(),
    users: new Map(),
    lastId: 0,
    rev: 0,
  });
}

/** Datele DEMO sunt fictive: nu se salvează în DB (doar utilizatorii și setările). PERSIST_DEMO=true le salvează (folosit la teste). */
export const persistData = () => store().mode === "live" || process.env.PERSIST_DEMO === "true";
const persist = (job: Job, opts?: { key?: string; barrier?: boolean }) => {
  if (persistData()) rawEnqueue(job, opts);
};
const json = (x: unknown) => JSON.parse(JSON.stringify(x)) as Prisma.InputJsonValue;

export const touch = () => void (store().rev += 1);
const MAX_EVENTS_MEM = 4000;
const MAX_EVENTS_DB = 20000;
export const HIST_MAX = 720;

function nextId(): number {
  const s = store();
  s.lastId = Math.max(s.lastId + 1, Date.now() * 1000);
  return s.lastId;
}

/* ────────────────────────────── hidratare din Mongo ────────────────────────────── */

export function ensureHydrated(): Promise<void> {
  const s = store();
  if (s.hydrated) return Promise.resolve();
  if (!s.hydrating) {
    s.hydrating = hydrate()
      .then(() => {
        s.hydrated = true;
        s.hydrateError = null;
      })
      .catch((e) => {
        s.hydrateError = String((e as Error)?.message ?? e);
        console.error("[pvmon] hidratare MongoDB eșuată (continui în memorie, reîncerc în 15s):", s.hydrateError);
        s.hydrating = null;
        setTimeout(() => void ensureHydrated(), 15_000).unref?.();
      });
  }
  return s.hydrating ?? Promise.resolve();
}

async function hydrate(): Promise<void> {
  const s = store();
  if (!dbConfigured()) {
    // fără bază de date: utilizatorul din .env.local există doar în memorie (util pentru încercări locale)
    const email = process.env.SEED_USER_EMAIL?.trim().toLowerCase();
    const pw = process.env.SEED_USER_PASSWORD;
    if (email && pw) s.users.set(email, newUser(email, await hashPassword(pw)));
    s.hydrated = true;
    return;
  }
  const db = prisma();
  const keep = persistData();
  const [settingsRow, events, incidents, metas, users] = await Promise.all([
    db.pvSettings.findUnique({ where: { id: "main" } }),
    keep ? db.pvEvent.findMany({ orderBy: { seq: "desc" }, take: MAX_EVENTS_MEM }) : [],
    keep ? db.pvIncident.findMany({ orderBy: { lastSeen: "desc" }, take: 2000 }) : [],
    keep ? db.pvMeta.findMany() : [],
    db.pvUser.findMany(),
  ]);

  if (settingsRow) s.settings = { ...DEFAULT_SETTINGS, ...(settingsRow.data as unknown as Settings) };

  const memEvents = s.events;
  const dbEvents = events
    .reverse()
    .map((r): LogEvent => ({ id: r.seq, ts: r.ts, entityId: r.entityId, entityName: r.entityName, type: r.type as LogEvent["type"], severity: r.severity as Severity, rule: r.rule, message: r.message, detail: r.detail ?? undefined, value: r.value ?? undefined }))
    .filter((e) => !memEvents.some((m) => m.id === e.id));
  s.events = [...dbEvents, ...memEvents].slice(-MAX_EVENTS_MEM);
  if (s.events.length) s.lastId = Math.max(s.lastId, s.events[s.events.length - 1].id);

  for (const r of incidents) {
    const inc: Incident = { ...r, key: r.key ?? undefined, detail: r.detail ?? undefined, source: r.source as Incident["source"], severity: r.severity as Severity };
    s.incidents.set(inc.id, inc);
    if (inc.resolvedAt == null && inc.key) s.openIncidentByKey.set(inc.key, inc.id);
  }

  for (const r of metas) {
    if (r.id.startsWith("ent:")) s.meta.set(r.id.slice(4), r.data as unknown as Meta);
    else if (r.id.startsWith("alert:")) {
      const a = r.data as unknown as ActiveAlert;
      if (!s.alerts.has(a.key)) s.alerts.set(a.key, a);
    } else if (r.id === "seen-tasks") {
      for (const u of ((r.data as unknown as { upids?: string[] }).upids ?? [])) s.seenTasks.add(u);
    }
  }

  for (const u of users) s.users.set(u.email, userFromRow(u));
  await seedUser();
  touch();
}

async function seedUser(): Promise<void> {
  const email = process.env.SEED_USER_EMAIL?.trim().toLowerCase();
  const pw = process.env.SEED_USER_PASSWORD;
  if (!email || !pw) return;
  const s = store();
  if (s.users.has(email)) return;
  const hash = await hashPassword(pw);
  // update gol: nu suprascrie niciodată un utilizator existent
  const u = await prisma().pvUser.upsert({ where: { email }, update: {}, create: { email, hash } });
  s.users.set(email, userFromRow(u));
}

export async function findUser(email: string): Promise<UserDoc | null> {
  await Promise.race([ensureHydrated(), new Promise((r) => setTimeout(r, 10_000))]); // nu blocăm login-ul dacă baza de date nu răspunde
  return store().users.get(email.trim().toLowerCase()) ?? null;
}

/* ────────────────────────────── persistență meta ────────────────────────────── */

const putMeta = (id: string, data: unknown) => {
  const d = json(data);
  persist((db) => db.pvMeta.upsert({ where: { id }, create: { id, data: d }, update: { data: d } }), { key: `meta:${id}` });
};
const delMeta = (id: string) => persist((db) => db.pvMeta.deleteMany({ where: { id } }), { key: `meta:${id}` });

export function saveMeta(entityId: string) {
  const m = store().meta.get(entityId);
  if (m) putMeta(`ent:${entityId}`, m);
}
export function getMeta(entityId: string): Meta {
  const s = store();
  let m = s.meta.get(entityId);
  if (!m) {
    m = {};
    s.meta.set(entityId, m);
  }
  return m;
}
const saveAlert = (a: ActiveAlert) => putMeta(`alert:${a.key}`, a);
const deleteAlertDoc = (key: string) => delMeta(`alert:${key}`);

export function markTaskSeen(upid: string) {
  const s = store();
  s.seenTasks.add(upid);
  s.seenTasksDirty = true;
}

let incFlushAt = 0;
/** Incidentele modificate se scriu la max. 20s (lastSeen se schimbă la fiecare citire); acțiunile utilizatorului forțează scrierea. */
function flushIncidents(force: boolean) {
  const s = store();
  const now = Date.now();
  if (!s.dirtyIncidents.size || (!force && now - incFlushAt < 20_000)) return;
  incFlushAt = now;
  for (const id of s.dirtyIncidents) {
    const inc = s.incidents.get(id);
    if (!inc) continue;
    const row = {
      key: inc.key ?? null, entityId: inc.entityId, entityName: inc.entityName, rule: inc.rule, severity: inc.severity, message: inc.message,
      detail: inc.detail ?? null, firstSeen: inc.firstSeen, lastSeen: inc.lastSeen, occurrences: inc.occurrences, resolvedAt: inc.resolvedAt,
      acknowledged: inc.acknowledged, acknowledgedAt: inc.acknowledgedAt, source: inc.source,
    };
    persist((db) => db.pvIncident.upsert({ where: { id }, create: { id, ...row }, update: row }), { key: `inc:${id}` });
  }
  s.dirtyIncidents.clear();
}

/** Apelat periodic din monitor: scrie incidentele modificate, task-urile văzute și curăță istoricul vechi. */
export async function maintenance(): Promise<void> {
  const s = store();
  flushIncidents(false);
  if (s.seenTasksDirty) {
    s.seenTasksDirty = false;
    const upids = [...s.seenTasks].slice(-1500);
    s.seenTasks = new Set(upids);
    putMeta("seen-tasks", { upids });
  }
}

export async function trimDb(): Promise<void> {
  if (!dbConfigured() || !persistData()) return;
  try {
    const db = prisma();
    const n = await db.pvEvent.count();
    if (n > MAX_EVENTS_DB) {
      const cutoff = await db.pvEvent.findMany({ orderBy: { seq: "desc" }, skip: MAX_EVENTS_DB - 1, take: 1, select: { seq: true } });
      if (cutoff[0]) await db.pvEvent.deleteMany({ where: { seq: { lt: cutoff[0].seq } } });
    }
  } catch (e) {
    console.error("[pvmon] trim eșuat:", (e as Error).message);
  }
}

/* ────────────────────────────── evenimente / incidente ────────────────────────────── */

export function emit(ev: Omit<LogEvent, "id" | "ts"> & { ts?: number }, opts: { notifyResolved?: boolean } = {}): LogEvent {
  const s = store();
  const full: LogEvent = { ...ev, id: nextId(), ts: ev.ts ?? Date.now() };
  s.events.push(full);
  if (s.events.length > MAX_EVENTS_MEM) s.events.splice(0, s.events.length - MAX_EVENTS_MEM);
  if (persistData())
    enqueueEvent({ seq: full.id, ts: full.ts, entityId: full.entityId, entityName: full.entityName, type: full.type, severity: full.severity, rule: full.rule, message: full.message, detail: full.detail ?? null, value: full.value ?? null });
  if (full.type !== "resolved" && SEV_RANK[full.severity] >= SEV_RANK.error) {
    const m = getMeta(full.entityId);
    if (!m.lastError || full.ts >= m.lastError.ts) {
      // task-urile vechi din istoric nu „întorc” ultima eroare în trecut
      m.lastError = { ts: full.ts, message: full.message, severity: full.severity };
      saveMeta(full.entityId);
    }
  }
  if (Date.now() - full.ts < 10 * 60_000) notifyExternal(full, opts.notifyResolved); // nu spamăm cu evenimente vechi (ex. task-uri din istoric)
  touch();
  return full;
}

function upsertIncident(a: { key: string; entityId: string; entityName: string; rule: string; severity: Severity; message: string; detail?: string }, now: number) {
  const s = store();
  const openId = s.openIncidentByKey.get(a.key);
  const open = openId ? s.incidents.get(openId) : undefined;
  if (open) {
    open.lastSeen = now;
    open.occurrences += 1;
    if (SEV_RANK[a.severity] >= SEV_RANK[open.severity]) {
      open.severity = a.severity;
      open.message = a.message;
    }
    if (a.detail) open.detail = a.detail;
    s.dirtyIncidents.add(open.id);
    return open;
  }
  const inc: Incident = {
    id: `inc-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    key: a.key,
    entityId: a.entityId,
    entityName: a.entityName,
    rule: a.rule,
    severity: a.severity,
    message: a.message,
    detail: a.detail,
    firstSeen: now,
    lastSeen: now,
    occurrences: 1,
    resolvedAt: null,
    acknowledged: false,
    acknowledgedAt: null,
    source: "auto",
  };
  s.incidents.set(inc.id, inc);
  s.openIncidentByKey.set(a.key, inc.id);
  s.dirtyIncidents.add(inc.id);
  return inc;
}

/** Un eveniment punctual (ex. task eșuat) salvat direct ca incident rezolvat. */
export function recordPointIncident(e: { entityId: string; entityName: string; rule: string; severity: Severity; message: string; detail?: string }, ts: number) {
  const s = store();
  const inc: Incident = {
    id: `inc-${ts.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    entityId: e.entityId,
    entityName: e.entityName,
    rule: e.rule,
    severity: e.severity,
    message: e.message,
    detail: e.detail,
    firstSeen: ts,
    lastSeen: ts,
    occurrences: 1,
    resolvedAt: ts,
    acknowledged: false,
    acknowledgedAt: null,
    source: "auto",
  };
  s.incidents.set(inc.id, inc);
  s.dirtyIncidents.add(inc.id);
  touch();
}

/* ────────────────────────────── alerte (mașină de stări) ────────────────────────────── */

export interface Desired {
  rule: string;
  severity: Severity;
  message: string;
  value?: number;
}

const matchScope = (rule: string, scopes: string[]) => scopes.some((sc) => rule === sc || rule.startsWith(sc + ":"));

export function reconcile(ent: Entity, desired: Desired[], scopes: string[], now: number) {
  const s = store();
  const want = new Map(desired.map((d) => [d.rule, d]));

  for (const d of desired) {
    const key = `${ent.id}|${d.rule}`;
    const cur = s.alerts.get(key);
    if (!cur) {
      const a: ActiveAlert = {
        key, entityId: ent.id, entityName: ent.name, entityKind: ent.kind, rule: d.rule, severity: d.severity,
        message: d.message, value: d.value, firstSeen: now, lastSeen: now, changedAt: now, acknowledged: false,
      };
      s.alerts.set(key, a);
      saveAlert(a);
      emit({ entityId: ent.id, entityName: ent.name, type: "alert", severity: d.severity, rule: d.rule, message: d.message, value: d.value });
      if (SEV_RANK[d.severity] >= SEV_RANK.error) upsertIncident(a, now);
    } else {
      const changed = cur.severity !== d.severity;
      cur.lastSeen = now;
      cur.value = d.value;
      cur.message = d.message;
      cur.entityName = ent.name;
      if (changed) {
        const up = SEV_RANK[d.severity] > SEV_RANK[cur.severity];
        const prevSev = cur.severity;
        cur.severity = d.severity;
        cur.changedAt = now;
        if (up) cur.acknowledged = false; // o înrăutățire reapare ca nerecunoscută
        saveAlert(cur);
        emit({
          entityId: ent.id, entityName: ent.name, type: up ? "escalated" : "reduced", severity: d.severity, rule: d.rule,
          message: `${prevSev} → ${d.severity}: ${d.message}`, value: d.value,
        });
        if (SEV_RANK[d.severity] >= SEV_RANK.error) upsertIncident(cur, now);
      } else {
        const oid = s.openIncidentByKey.get(key);
        if (oid) {
          const inc = s.incidents.get(oid);
          if (inc) {
            inc.lastSeen = now;
            s.dirtyIncidents.add(oid);
          }
        }
      }
    }
  }

  for (const [key, a] of [...s.alerts]) {
    if (a.entityId !== ent.id || want.has(a.rule) || !matchScope(a.rule, scopes)) continue;
    resolveAlert(key, now, "Revenit la normal");
  }
}

export function resolveAlert(key: string, now: number, prefix = "Rezolvat") {
  const s = store();
  const a = s.alerts.get(key);
  if (!a) return;
  s.alerts.delete(key);
  deleteAlertDoc(key);
  const durS = Math.round((now - a.firstSeen) / 1000);
  const important = SEV_RANK[a.severity] >= SEV_RANK.error;
  emit(
    { entityId: a.entityId, entityName: a.entityName, type: "resolved", severity: "info", rule: a.rule, message: `${prefix}: ${a.message}`, detail: `A durat ${durS < 60 ? durS + "s" : Math.round(durS / 60) + " min"}` },
    { notifyResolved: important },
  );
  const oid = s.openIncidentByKey.get(key);
  if (oid) {
    const inc = s.incidents.get(oid);
    if (inc) {
      inc.resolvedAt = now;
      inc.lastSeen = now;
      s.dirtyIncidents.add(oid);
    }
    s.openIncidentByKey.delete(key);
  }
}

export function recomputeSeverity() {
  const s = store();
  const worst = new Map<string, { sev: Severity | null; n: number }>();
  for (const a of s.alerts.values()) {
    const w = worst.get(a.entityId) ?? { sev: null, n: 0 };
    w.n += 1;
    if (!a.acknowledged && (w.sev == null || SEV_RANK[a.severity] > SEV_RANK[w.sev])) w.sev = a.severity;
    worst.set(a.entityId, w);
  }
  for (const e of s.entities.values()) {
    const w = worst.get(e.id);
    e.activeAlerts = w?.n ?? 0;
    e.pending = s.pending.get(e.id) ?? null;
    e.severity = w?.sev ?? null;
    const m = s.meta.get(e.id);
    e.lastError = m?.lastError ?? null;
    e.lastStateChange = m?.lastStateChange ?? null;
  }
}

/* ────────────────────────────── acțiuni utilizator ────────────────────────────── */

export function ackAlert(key: string | "all", entityId?: string, value = true) {
  const s = store();
  const now = Date.now();
  for (const a of s.alerts.values()) {
    if (key !== "all" && a.key !== key) continue;
    if (entityId && a.entityId !== entityId) continue;
    a.acknowledged = value;
    saveAlert(a);
    const oid = s.openIncidentByKey.get(a.key);
    const inc = oid ? s.incidents.get(oid) : undefined;
    if (inc) {
      inc.acknowledged = value;
      inc.acknowledgedAt = value ? now : null;
      s.dirtyIncidents.add(inc.id);
    }
  }
  recomputeSeverity();
  touch();
}

/** Șterge DOAR jurnalul (colecția pvmon_events). Alertele active și incidentele salvate rămân. */
export function clearEvents(entityId?: string): number {
  const s = store();
  const before = s.events.length;
  s.events = entityId ? s.events.filter((e) => e.entityId !== entityId) : [];
  const removed = before - s.events.length;
  touch();
  // barieră: evenimentele deja în coadă se scriu întâi, cele noi după ștergere
  persist((db) => db.pvEvent.deleteMany({ where: entityId ? { entityId } : {} }), { barrier: true });
  return removed;
}

export function incidentAction(action: string, id?: string, eventId?: number): boolean {
  const s = store();
  const now = Date.now();
  if (action === "ack" || action === "unack") {
    const inc = id ? s.incidents.get(id) : undefined;
    if (!inc) return false;
    inc.acknowledged = action === "ack";
    inc.acknowledgedAt = action === "ack" ? now : null;
    s.dirtyIncidents.add(inc.id);
  } else if (action === "delete" && id) {
    const inc = s.incidents.get(id);
    if (!inc) return false;
    s.incidents.delete(id);
    if (inc.key && s.openIncidentByKey.get(inc.key) === id) s.openIncidentByKey.delete(inc.key);
    s.dirtyIncidents.delete(id);
    persist((db) => db.pvIncident.deleteMany({ where: { id } }), { key: `inc:${id}` });
  } else if (action === "clearResolved") {
    const ids = [...s.incidents.values()].filter((i) => i.resolvedAt != null).map((i) => i.id);
    for (const i of ids) {
      s.incidents.delete(i);
      s.dirtyIncidents.delete(i);
    }
    if (ids.length) persist((db) => db.pvIncident.deleteMany({ where: { id: { in: ids } } }));
  } else if (action === "saveEvent" && eventId != null) {
    const ev = s.events.find((e) => e.id === eventId);
    if (!ev) return false;
    const inc: Incident = {
      id: `inc-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      entityId: ev.entityId, entityName: ev.entityName, rule: ev.rule, severity: ev.severity, message: ev.message, detail: ev.detail,
      firstSeen: ev.ts, lastSeen: ev.ts, occurrences: 1, resolvedAt: ev.ts, acknowledged: false, acknowledgedAt: null, source: "manual",
    };
    s.incidents.set(inc.id, inc);
    s.dirtyIncidents.add(inc.id);
  } else return false;
  flushIncidents(true);
  touch();
  return true;
}

export function saveSettings(next: Settings) {
  const s = store();
  s.settings = next;
  const data = json(next);
  rawEnqueue((db) => db.pvSettings.upsert({ where: { id: "main" }, create: { id: "main", data }, update: { data } }), { key: "settings" });
  touch();
}

/* ────────────────────────────── vizualizări pentru API ────────────────────────────── */

const round = (n: number | null | undefined, d = 1) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

export function buildState(): StateResponse {
  const s = store();
  const entities: EntitySummary[] = [];
  for (const e of s.entities.values()) {
    const h = s.hist.get(e.id);
    entities.push({ ...e, spark: h ? (h.cpu.slice(-40).map((v) => v ?? 0) as number[]) : [] });
  }
  const events = s.events;
  return {
    now: Date.now(),
    rev: s.rev,
    mode: s.mode,
    pollIntervalMs: s.pollIntervalMs,
    lastPollAt: s.lastPollAt,
    servers: [...s.servers.values()],
    entities,
    alerts: [...s.alerts.values()].sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.changedAt - a.changedAt),
    recentEvents: events.slice(-80),
    latestSeq: events.length ? events[events.length - 1].id : 0,
    openIncidents: [...s.incidents.values()].filter((i) => i.resolvedAt == null && !i.acknowledged).length,
    settings: s.settings,
    configError: s.configError,
    persistence: !dbConfigured() ? "off" : s.hydrated && dbStatus().failures === 0 && !s.hydrateError ? "ok" : "degraded",
  };
}

export function buildDetail(id: string): DetailResponse | null {
  const s = store();
  const entity = s.entities.get(id);
  if (!entity) return null;
  const h = s.hist.get(id);
  const rt = s.rt.get(id);
  const history: History = h
    ? {
        t: h.t,
        cpu: h.cpu.map((v) => round(v)),
        mem: h.mem.map((v) => round(v)),
        disk: h.disk.map((v) => round(v)),
        netIn: h.netIn.map((v) => round(v, 0)),
        netOut: h.netOut.map((v) => round(v, 0)),
        diskRead: h.diskRead.map((v) => round(v, 0)),
        diskWrite: h.diskWrite.map((v) => round(v, 0)),
      }
    : { t: [], cpu: [], mem: [], disk: [], netIn: [], netOut: [], diskRead: [], diskWrite: [] };
  const agentRt = entity.source === "agent" && entity.vmid != null ? getAgent(entity.vmid) : undefined;
  return {
    entity,
    agent: agentRt ? agentInfoOf(agentRt) : null,
    filesystems: rt?.fs ?? [],
    history,
    events: s.events.filter((e) => e.entityId === id).slice(-500),
    alerts: [...s.alerts.values()].filter((a) => a.entityId === id).sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity]),
    tasks: rt?.tasks ?? [],
  };
}

/**
 * JSON-ul pentru /api/state și /api/vm se construiește o singură dată pe versiune (rev), indiferent câți clienți îl cer.
 * rev se schimbă la fiecare citire, alertă, acțiune sau setare, deci memoria cache nu poate servi date „vechi” mai mult de o citire.
 */
const jsonCache: { rev: number; state: string; vm: Map<string, string | null> } = { rev: -1, state: "", vm: new Map() };
function syncCache() {
  const rev = store().rev;
  if (jsonCache.rev !== rev) {
    jsonCache.rev = rev;
    jsonCache.state = "";
    jsonCache.vm.clear();
  }
}
export function stateJson(): string {
  syncCache();
  return (jsonCache.state ||= JSON.stringify(buildState()));
}
export function detailJson(id: string): string | null {
  syncCache();
  if (!jsonCache.vm.has(id)) {
    const d = buildDetail(id);
    jsonCache.vm.set(id, d ? JSON.stringify(d) : null);
  }
  return jsonCache.vm.get(id) ?? null;
}

export function listIncidents(): Incident[] {
  return [...store().incidents.values()].sort((a, b) => b.lastSeen - a.lastSeen);
}

export function listEvents(opts: { entityId?: string; limit?: number }): LogEvent[] {
  const ev = store().events;
  const out = opts.entityId ? ev.filter((e) => e.entityId === opts.entityId) : ev;
  return out.slice(-(opts.limit ?? 1000));
}
