import "server-only";
import { buildCommand, MAINTENANCE_BY_KEY, MAX_CUSTOM_COMMAND, POWER_LABEL, type ExecResult, type PowerAction } from "./maintenance";
import { AgentSource } from "./agentSource";
import { ensureAgentsLoaded, getAgent, hasAgents, takeNewLogs } from "./agents";
import { MockSource } from "./mock";
import { loadPdmConfig, PdmHub, PdmRemoteSource, PdmStatusSource } from "./pdm";
import { loadServerConfigs, PveSource } from "./proxmox";
import type { DataSource, RawResource, RawTask } from "./sources";
import { fmtBytes } from "./format";
import {
  emit, ensureHydrated, getMeta, HIST_MAX, maintenance, markTaskSeen, reconcile, recordPointIncident, recomputeSeverity,
  resolveAlert, saveMeta, store, touch, trimDb, type Desired, type Runtime,
} from "./store";
import type { Entity, EntityKind, FsInfo, History, Severity, TaskInfo, Thresholds } from "./types";
import { SEV_RANK } from "./types";

interface MonitorState {
  started: boolean;
  timer: NodeJS.Timeout | null;
  running: boolean;
  sources: DataSource[];
  ticks: number;
  orphanChecked: Set<string>;
  kick: ((ms: number) => void) | null;
  modeDecided: boolean;
  pdm?: PdmHub | null;
}
const g = globalThis as unknown as { __pvmonMonitor?: MonitorState };
const M = (g.__pvmonMonitor ??= { started: false, timer: null, running: false, sources: [], ticks: 0, orphanChecked: new Set(), kick: null, modeDecided: false });

/* ───────────────────────────── pornire ───────────────────────────── */

export function startMonitor(): void {
  if (M.started) return;
  M.started = true;
  const s = store();
  const loaded = process.env.DEMO_MODE === "true" ? { servers: [], error: null } : loadServerConfigs();
  const cfgs = loaded.servers;
  s.configError = loaded.error;
  // Proxmox (dacă e configurat) + agenți (mereu). Datele DEMO se adaugă la primul tick doar dacă nu există nimic real.
  const pdmCfg = process.env.DEMO_MODE === "true" ? null : loadPdmConfig();
  M.pdm = pdmCfg ? new PdmHub(pdmCfg) : null;
  M.sources = [...cfgs.map((c) => new PveSource(c)), ...(M.pdm ? [new PdmStatusSource(M.pdm)] : []), new AgentSource()];
  s.mode = cfgs.length || M.pdm ? "live" : "demo"; // provizoriu; se stabilește definitiv la primul tick (după ce aflăm dacă există agenți)
  const secs = Number(process.env.POLL_INTERVAL_SECONDS);
  s.pollIntervalMs = Math.max(3, Number.isFinite(secs) && secs > 0 ? secs : cfgs.length || M.pdm ? 10 : 5) * 1000;
  M.sources.forEach(registerSource);
  const loop = async () => {
    try {
      await tick();
    } catch (e) {
      console.error("[pvmon] tick eșuat:", (e as Error).message);
    }
    M.timer = setTimeout(loop, s.pollIntervalMs);
    M.timer.unref?.();
  };
  M.kick = (ms: number) => {
    if (M.timer) clearTimeout(M.timer);
    M.timer = setTimeout(() => void loop(), ms);
    M.timer.unref?.();
  };
  // Pornire amânată + unref: procesele scurte (ex. workerii de la `next build`) se închid înainte să atingă rețeaua/DB.
  setTimeout(() => {
    void ensureHydrated();
    void loop();
    console.log(`[pvmon] monitor pornit (${s.mode}, ${M.sources.length} server(e), interval ${s.pollIntervalMs / 1000}s)`);
  }, 1500).unref?.();
}

function registerSource(src: DataSource) {
  store().servers.set(src.id, { id: src.id, name: src.name, url: src.url, ok: false, lastOk: null, lastAttempt: null, lastError: null, latencyMs: null, consecutiveFails: 0, nodes: 0, guests: 0, actions: src.actions, kind: src.kind });
}

/** Demo doar când nu există nimic real: fără Proxmox configurat și fără mașini cu agent (sau DEMO_MODE=true). */
async function decideMode() {
  const s = store();
  await ensureAgentsLoaded();
  M.modeDecided = true;
  const realProxmox = M.sources.some((x) => x.kind === "proxmox");
  if (process.env.DEMO_MODE === "true" || (!realProxmox && !hasAgents())) {
    for (const src of [new MockSource("demo-1", "Proxmox Demo A"), new MockSource("demo-2", "Proxmox Demo B")]) {
      M.sources.push(src);
      registerSource(src);
    }
    s.mode = "demo";
  } else s.mode = "live";
}

/** Șterge o resursă din memorie (ex. mașină cu agent eliminată), fără evenimente. */
export function dropEntity(id: string): void {
  const s = store();
  s.entities.delete(id);
  s.rt.delete(id);
  s.hist.delete(id);
  s.meta.delete(id);
  s.pending.delete(id);
  for (const [k, a] of [...s.alerts]) if (a.entityId === id) s.alerts.delete(k);
  recomputeSeverity();
  touch();
}

/** Iese din modul demo: șterge datele simulate (din memorie; nu s-au salvat niciodată în DB). */
export function leaveDemo(): void {
  const s = store();
  const ids = M.sources.filter((x) => x.kind === "demo").map((x) => x.id);
  if (!ids.length) {
    if (s.mode === "demo") s.mode = "live";
    return;
  }
  const own = (id: string) => ids.some((d) => id.startsWith(d + ":"));
  M.sources = M.sources.filter((x) => x.kind !== "demo");
  for (const id of [...s.entities.keys()]) if (own(id)) { s.entities.delete(id); s.rt.delete(id); s.hist.delete(id); s.meta.delete(id); s.pending.delete(id); }
  for (const [k, a] of [...s.alerts]) if (own(a.entityId)) s.alerts.delete(k);
  s.events = s.events.filter((e) => !own(e.entityId));
  for (const [k, i] of [...s.incidents]) if (own(i.entityId)) { s.incidents.delete(k); if (i.key) s.openIncidentByKey.delete(i.key); s.dirtyIncidents.delete(k); }
  ids.forEach((d) => s.servers.delete(d));
  s.mode = "live";
  recomputeSeverity();
  touch();
}

/** Fiecare server din Datacenter Manager devine o sursă; cele adăugate ulterior acolo apar singure. */
async function syncPdm() {
  if (!M.pdm) return;
  const remotes = await M.pdm.remoteIds().catch(() => null);
  if (!remotes) return; // eroarea e raportată de PdmStatusSource
  const names = new Set(M.sources.filter((x) => x.kind === "proxmox").map((x) => x.name));
  for (const remote of remotes) {
    const src = new PdmRemoteSource(M.pdm, remote, names.has(remote) ? `${remote} (DC)` : remote);
    if (M.sources.some((x) => x.id === src.id)) continue;
    M.sources.push(src);
    registerSource(src);
  }
}

async function tick() {
  if (M.running) return;
  M.running = true;
  try {
    const s = store();
    await Promise.race([ensureHydrated(), new Promise((r) => setTimeout(r, 12000))]);
    await syncPdm();
    if (!M.modeDecided) await decideMode();
    await Promise.all(M.sources.map((src) => pollServer(src)));
    if (M.ticks === 0 && s.hydrated) dropForeignAlerts();
    settlePending();
    s.lastPollAt = Date.now();
    recomputeSeverity();
    await maintenance();
    M.ticks++;
    if (M.ticks % 360 === 0) void trimDb();
    touch();
  } finally {
    M.running = false;
  }
}

/** Alerte salvate pentru servere care nu mai există în configurare (ex. eliminate sau trecere din demo în live) nu s-ar mai rezolva niciodată. */
function dropForeignAlerts() {
  const s = store();
  const now = Date.now();
  for (const a of [...s.alerts.values()]) {
    if (!M.sources.some((src) => a.entityId.startsWith(src.id + ":"))) resolveAlert(a.key, now, "Server eliminat din configurare");
  }
}

/* ───────────────────────────── utilitare ───────────────────────────── */

const ids = {
  node: (sid: string, n: string) => `${sid}:node:${n}`,
  guest: (sid: string, t: string, v: number) => `${sid}:${t}:${v}`,
  storage: (sid: string, n: string, st: string) => `${sid}:storage:${n}/${st}`,
  server: (sid: string) => `${sid}:server`,
};

function blank(id: string, kind: EntityKind, src: DataSource, node: string, name: string, vmid?: number): Entity {
  return {
    id, kind, serverId: src.id, serverName: src.name, node, vmid, name, status: "unknown",
    cpu: null, memUsed: null, memTotal: null, memPct: null, diskUsed: null, diskTotal: null, diskPct: null,
    netInRate: null, netOutRate: null, diskReadRate: null, diskWriteRate: null, uptime: null,
    agent: "n/a", fsCount: 0, lastRead: 0, lastStateChange: null, lastError: null, severity: null, activeAlerts: 0, pending: null,
  };
}

function entity(src: DataSource, id: string, kind: EntityKind, node: string, name: string, vmid?: number): Entity {
  const s = store();
  let e = s.entities.get(id);
  if (!e) {
    e = blank(id, kind, src, node, name, vmid);
    s.entities.set(id, e);
    s.rt.set(id, { cpuStreak: 0, agentFails: 0, fsAt: 0, fs: [], agent: "n/a", tasks: [] });
    const m = s.meta.get(id);
    if (m) {
      e.lastStateChange = m.lastStateChange ?? null;
      e.lastError = m.lastError ?? null;
      e.lastRead = m.lastRead ?? 0;
    }
  }
  e.name = name;
  e.node = node;
  e.serverName = src.name;
  e.source = src.kind === "agent" ? "agent" : "proxmox";
  return e;
}

function runtime(id: string): Runtime {
  const s = store();
  let r = s.rt.get(id);
  if (!r) {
    r = { cpuStreak: 0, agentFails: 0, fsAt: 0, fs: [], agent: "n/a", tasks: [] };
    s.rt.set(id, r);
  }
  return r;
}

function levelFor(value: number, t: Thresholds, cur: Severity | undefined, hyst: number): Severity | null {
  let raw: Severity | null = value >= t.critical ? "critical" : value >= t.error ? "error" : value >= t.warning ? "warning" : null;
  if (cur && cur !== "info") {
    const rawRank = raw ? SEV_RANK[raw] : 0;
    if (rawRank < SEV_RANK[cur] && value >= t[cur] - hyst) raw = cur; // histerezis: nu oscilăm pe prag
  }
  return raw;
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const x = items[i++];
        try {
          await fn(x);
        } catch {
          /* ignorat: fiecare apel își gestionează erorile */
        }
      }
    }),
  );
}

function pushHistory(e: Entity, now: number) {
  const s = store();
  let h = s.hist.get(e.id);
  if (!h) {
    h = { t: [], cpu: [], mem: [], disk: [], netIn: [], netOut: [], diskRead: [], diskWrite: [] } satisfies History;
    s.hist.set(e.id, h);
  }
  h.t.push(now);
  h.cpu.push(e.cpu);
  h.mem.push(e.memPct);
  h.disk.push(e.diskPct);
  h.netIn.push(e.netInRate);
  h.netOut.push(e.netOutRate);
  h.diskRead.push(e.diskReadRate);
  h.diskWrite.push(e.diskWriteRate);
  if (h.t.length > HIST_MAX) for (const k of Object.keys(h) as (keyof History)[]) h[k].splice(0, h[k].length - HIST_MAX);
}

const MANUAL_STOP = new Set(["qmstop", "qmshutdown", "qmreboot", "vzstop", "vzshutdown", "vzreboot", "qmsuspend"]);
const SKIP_TASKS = new Set(["vncproxy", "vncshell", "spiceproxy", "termproxy", "vzshell"]);
const TASK_LABEL: Record<string, string> = {
  qmstart: "Pornire VM", qmstop: "Oprire VM", qmshutdown: "Shutdown VM", qmreboot: "Repornire VM", qmigrate: "Migrare VM",
  qmrestore: "Restaurare VM", qmclone: "Clonare VM", qmcreate: "Creare VM", qmdestroy: "Ștergere VM", vzstart: "Pornire CT",
  vzstop: "Oprire CT", vzshutdown: "Shutdown CT", vzreboot: "Repornire CT", vzdump: "Backup", vzcreate: "Creare CT", vzdestroy: "Ștergere CT",
  aptupdate: "Actualizare pachete", srvreload: "Reload serviciu", imgcopy: "Copiere imagine", qmsnapshot: "Snapshot VM", vzsnapshot: "Snapshot CT",
};

/* ───────────────────────────── ajutoare detecție ───────────────────────────── */

function pushRestart(meta: ReturnType<typeof getMeta>, ts: number) {
  meta.restarts = [...(meta.restarts ?? []).filter((x) => x > ts - 24 * 3600_000), ts];
}

/** Backup eșuat rămâne problemă până apare un backup reușit mai nou. */
function backupDesired(meta: ReturnType<typeof getMeta>, now: number): Desired[] {
  if (!meta.backupFailedAt) return [];
  const ago = Math.max(1, Math.round((now - meta.backupFailedAt) / 60_000));
  return [{ rule: "backup", severity: "error", message: `Ultimul backup a eșuat acum ${ago < 120 ? ago + " min" : Math.round(ago / 60) + " h"}: ${meta.backupFailMsg ?? "eroare necunoscută"}` }];
}

export interface Forecast {
  slopePerHour: number;
  etaHours: number;
  spanMin: number;
}

/** Regresie liniară pe ultima oră de istoric: în cât timp ajunge discul la 100%? */
export function forecastDisk(h: History | undefined): Forecast | null {
  if (!h || h.t.length < 8) return null;
  const last = h.t[h.t.length - 1];
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = h.t.length - 1; i >= 0 && h.t[i] >= last - 3600_000; i--) {
    const v = h.disk[i];
    if (v != null) {
      xs.push((h.t[i] - last) / 3600_000);
      ys.push(v);
    }
  }
  if (xs.length < 8) return null;
  const spanMin = (xs[0] - xs[xs.length - 1]) * 60;
  if (spanMin < 8) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  if (den === 0) return null;
  const slope = num / den;
  if (slope < 0.1) return null; // sub 0,1 puncte procentuale pe oră: nu e o tendință
  const now = my + slope * (0 - mx);
  return { slopePerHour: slope, etaHours: Math.max(0, (100 - now) / slope), spanMin };
}

export function fmtEtaHours(h: number): string {
  if (h < 1 / 6) return "mai puțin de 10 minute";
  if (h < 1) return `~${Math.round(h * 60)} minute`;
  if (h < 48) return `~${h.toFixed(h < 10 ? 1 : 0)} ore`;
  return `~${Math.round(h / 24)} zile`;
}

/* ───────────────────────────── citire server ───────────────────────────── */

async function pollServer(src: DataSource) {
  const s = store();
  const srv = s.servers.get(src.id)!;
  const now = Date.now();
  const t0 = now;
  srv.lastAttempt = now;
  const sEnt = entity(src, ids.server(src.id), "server", "", src.name);

  let resources: RawResource[];
  let tasks: RawTask[] = [];
  try {
    [resources, tasks] = await Promise.all([src.resources(), src.tasks().catch(() => [] as RawTask[])]);
  } catch (e) {
    srv.ok = false;
    srv.consecutiveFails += 1;
    srv.lastError = String((e as Error).message ?? e).slice(0, 300);
    srv.latencyMs = null;
    sEnt.status = "offline";
    for (const x of s.entities.values()) if (x.serverId === src.id && x.kind !== "server") x.status = "unknown";
    const desired: Desired[] =
      srv.consecutiveFails >= 2
        ? [{ rule: "unreachable", severity: "critical", message: `Serverul Proxmox nu răspunde: ${srv.lastError}` }]
        : [];
    reconcile(sEnt, desired, ["unreachable"], now);
    return;
  }

  srv.ok = true;
  srv.consecutiveFails = 0;
  srv.lastOk = now;
  srv.lastError = null;
  srv.latencyMs = Date.now() - t0;
  sEnt.status = "online";
  sEnt.latencyMs = srv.latencyMs;
  sEnt.lastRead = now;
  reconcile(sEnt, [], ["unreachable"], now);

  const settings = s.settings;
  const offlineNodes = new Set(resources.filter((r) => r.type === "node" && r.status !== "online").map((r) => r.node));
  const seen = new Set<string>([sEnt.id]);
  const guests: Array<{ e: Entity; r: RawResource }> = [];
  const others: Array<{ e: Entity; r: RawResource }> = [];

  for (const r of resources) {
    if (r.template === 1 || r.template === true) continue;
    if (r.type === "node") {
      const e = entity(src, ids.node(src.id, r.node), "node", r.node, r.node);
      seen.add(e.id);
      others.push({ e, r });
    } else if (r.type === "storage" && r.storage) {
      const e = entity(src, ids.storage(src.id, r.node, r.storage), "storage", r.node, r.storage);
      seen.add(e.id);
      others.push({ e, r });
    } else if ((r.type === "qemu" || r.type === "lxc") && r.vmid != null) {
      const e = entity(src, ids.guest(src.id, r.type, r.vmid), r.type, r.node, r.name ?? `${r.type}/${r.vmid}`, r.vmid);
      seen.add(e.id);
      guests.push({ e, r });
    }
  }
  srv.nodes = others.filter((o) => o.e.kind === "node").length;
  srv.guests = guests.length;

  // ── agent QEMU: filesystem-uri din interiorul VM-urilor (disk real, nu doar dimensiunea discului virtual)
  const needFs = guests.filter(({ e, r }) => r.type === "qemu" && r.status === "running" && !offlineNodes.has(r.node) && now - runtime(e.id).fsAt > (src.kind === "agent" ? 5_000 : 30_000));
  await pool(needFs, 8, async ({ e, r }) => {
    const rt = runtime(e.id);
    const res = await src.fsinfo(r.node, r.vmid!);
    rt.fsAt = Date.now();
    rt.agent = res.agent;
    if (res.agent === "ok") {
      rt.agentFails = 0;
      rt.agentLastOk = Date.now();
      rt.fs = res.filesystems.map((f): FsInfo => ({ mountpoint: f.mountpoint, type: f.type, used: f.used, total: f.total, pct: (f.used / f.total) * 100 }));
    } else if (res.agent === "not-responding") rt.agentFails += 1;
    else {
      rt.agentFails = 0;
      rt.fs = [];
    }
  });

  // ── task-uri recente (jurnal + oprire manuală vs. cădere)
  const manualStops = new Set<string>();
  const perEntityTasks = new Map<string, TaskInfo[]>();
  const guestByVmid = new Map(guests.map(({ e }) => [String(e.vmid), e]));
  for (const t of tasks) {
    if (SKIP_TASKS.has(t.type)) continue;
    const target = t.id && /^\d+$/.test(t.id) ? guestByVmid.get(t.id) : s.entities.get(ids.node(src.id, t.node));
    if (!target) continue;
    const list = perEntityTasks.get(target.id) ?? [];
    list.push({ upid: t.upid, type: t.type, user: t.user, status: t.status ?? (t.endtime ? "?" : "running"), start: t.starttime * 1000, end: t.endtime ? t.endtime * 1000 : null });
    perEntityTasks.set(target.id, list);
    if (MANUAL_STOP.has(t.type) && t.status === "OK" && t.endtime && t.endtime * 1000 >= now - 10 * 60_000 && t.id) manualStops.add(t.id);
  }
  for (const [id, list] of perEntityTasks) runtime(id).tasks = list.sort((a, b) => b.start - a.start).slice(0, 30);
  await processTasks(src, tasks, guestByVmid, now);

  // ── noduri + storage
  for (const { e, r } of others) {
    const rt = runtime(e.id);
    e.lastRead = now;
    if (r.type === "node") {
      const online = r.status === "online";
      e.status = online ? "online" : "offline";
      e.cpu = online && r.cpu != null ? r.cpu * 100 : null;
      e.cpus = r.maxcpu;
      e.memUsed = online ? (r.mem ?? null) : null;
      e.memTotal = r.maxmem ?? null;
      e.memPct = online && r.maxmem ? ((r.mem ?? 0) / r.maxmem) * 100 : null;
      e.diskUsed = r.disk ?? null;
      e.diskTotal = r.maxdisk ?? null;
      e.diskPct = r.maxdisk ? ((r.disk ?? 0) / r.maxdisk) * 100 : null;
      e.uptime = online ? (r.uptime ?? null) : null;
      const desired: Desired[] = [];
      if (!online) desired.push({ rule: "node-offline", severity: "critical", message: `Nodul ${r.node} este offline` });
      reconcile(e, [...desired, ...backupDesired(getMeta(e.id), now)], ["node-offline", "backup", "missing"], now);
      if (online) {
        evalResource(e, rt, settings, now, true, false);
        pushHistory(e, now);
      }
    } else {
      const available = r.status == null || r.status === "available";
      e.status = available ? "online" : "offline";
      e.diskUsed = r.disk ?? null;
      e.diskTotal = r.maxdisk ?? null;
      e.diskPct = r.maxdisk ? ((r.disk ?? 0) / r.maxdisk) * 100 : null;
      if (available) {
        evalResource(e, rt, settings, now, false, false);
        pushHistory(e, now);
      }
      const storageDesired: Desired[] = available ? [] : [{ rule: "storage-offline", severity: "error", message: `Storage-ul ${r.storage} nu este disponibil (stare raportată: ${r.status})` }];
      reconcile(e, storageDesired, ["storage-offline", "missing"], now);
    }
  }

  // ── VM / CT
  for (const { e, r } of guests) {
    const rt = runtime(e.id);
    const meta = getMeta(e.id);
    e.lastRead = now;
    e.cpus = r.maxcpu;
    e.tags = r.tags ? r.tags.split(/[;,]/).filter(Boolean) : undefined;
    e.memTotal = r.maxmem ?? null;

    if (offlineNodes.has(r.node)) {
      e.status = "unknown";
      continue; // nodul e offline: alerta e pe nod, nu pe fiecare VM
    }
    const status = r.status === "running" ? "running" : r.status === "stopped" ? "stopped" : "unknown";
    e.status = status;
    const running = status === "running";

    // rate din contoare cumulative
    if (running) {
      const prev = rt.prev;
      const cur = { t: now, netin: r.netin ?? 0, netout: r.netout ?? 0, diskread: r.diskread ?? 0, diskwrite: r.diskwrite ?? 0 };
      if (prev && now > prev.t && r.netin !== undefined) { // prin Datacenter Manager nu avem contoare de trafic
        const dt = (now - prev.t) / 1000;
        const rate = (a: number, b: number) => (a >= b ? (a - b) / dt : 0);
        e.netInRate = rate(cur.netin, prev.netin);
        e.netOutRate = rate(cur.netout, prev.netout);
        e.diskReadRate = rate(cur.diskread, prev.diskread);
        e.diskWriteRate = rate(cur.diskwrite, prev.diskwrite);
      }
      rt.prev = cur;
      e.cpu = (r.cpu ?? 0) * 100;
      e.memUsed = r.mem ?? null;
      e.memPct = r.maxmem ? ((r.mem ?? 0) / r.maxmem) * 100 : null;
      e.uptime = r.uptime ?? null;
    } else {
      rt.prev = undefined;
      e.cpu = e.memUsed = e.memPct = e.uptime = null;
      e.netInRate = e.netOutRate = e.diskReadRate = e.diskWriteRate = null;
      if (e.kind === "lxc") e.diskPct = null;
    }

    if (r.type === "qemu") {
      e.agent = running ? rt.agent : "n/a";
      e.fsCount = rt.fs.length;
      if (running && rt.fs.length) {
        const w = rt.fs.reduce((a, b) => (b.pct > a.pct ? b : a));
        e.diskPct = w.pct;
        e.diskUsed = w.used;
        e.diskTotal = w.total;
      } else if (running) {
        e.diskPct = e.diskUsed = null;
        e.diskTotal = r.maxdisk || null; // fără guest agent: știm doar mărimea discului alocat
      }
    } else if (running) {
      e.diskUsed = r.disk ?? null;
      e.diskTotal = r.maxdisk ?? null;
      e.diskPct = r.maxdisk ? ((r.disk ?? 0) / r.maxdisk) * 100 : null;
    }

    // tranziții de stare
    const prevStatus = meta.lastStatus;
    if (prevStatus !== status) {
      if (prevStatus) {
        meta.lastStateChange = now;
        if (status === "running") {
          const wasUnexpectedDown = meta.downSince != null;
          meta.downSince = null;
          const byUser = meta.expectStartAt != null && now - meta.expectStartAt < 5 * 60_000;
          if (wasUnexpectedDown && !byUser) {
            meta.rebootAt = now;
            emit({ entityId: e.id, entityName: e.name, type: "state", severity: "warning", rule: "state", message: "Mașina a repornit singură după o cădere (HA, autostart sau watchdog)" });
          } else emit({ entityId: e.id, entityName: e.name, type: "state", severity: "info", rule: "state", message: "Mașina a pornit" });
        } else if (status === "stopped" && prevStatus === "running") {
          if ((e.vmid != null && manualStops.has(String(e.vmid))) || (meta.expectStopAt != null && now - meta.expectStopAt < 10 * 60_000)) {
            meta.downSince = null;
            emit({ entityId: e.id, entityName: e.name, type: "state", severity: "info", rule: "state", message: "Mașina a fost oprită manual" });
          } else {
            meta.downSince = now;
            pushRestart(meta, now);
          }
        }
      }
      meta.lastStatus = status;
      saveMeta(e.id);
    }
    meta.lastRead = now; // doar în memorie: scriem meta în DB numai când se schimbă ceva

    // repornire între două citiri (uptime a scăzut) fără să fi fost cerută de noi
    if (running && e.uptime != null) {
      const expected = meta.expectStopAt != null && now - meta.expectStopAt < 10 * 60_000;
      if (prevStatus === "running" && rt.lastUptime != null && e.uptime + 5 < rt.lastUptime && !expected) {
        meta.rebootAt = now;
        pushRestart(meta, now);
        saveMeta(e.id);
        emit({ entityId: e.id, entityName: e.name, type: "state", severity: "warning", rule: "state", message: `Mașina a repornit neașteptat între două citiri (uptime ${Math.round(rt.lastUptime / 60)} min → ${Math.round(e.uptime / 60)} min)` });
      }
      rt.lastUptime = e.uptime;
    } else rt.lastUptime = undefined;

    const desiredGuest: Desired[] = [];
    if (status === "stopped" && meta.downSince)
      desiredGuest.push({ rule: "down", severity: "critical", message: e.source === "agent" ? "Mașina nu mai trimite date și nu a fost oprită din dashboard (căzută, oprită sau fără conexiune la dashboard)" : "Mașina s-a oprit neașteptat și nu răspunde (nu a fost oprită manual)" });
    if (meta.rebootAt && now - meta.rebootAt < 6 * 3600_000) desiredGuest.push({ rule: "reboot", severity: "warning", message: `Mașina a repornit neașteptat la ${new Date(meta.rebootAt).toLocaleTimeString("ro-RO")}` });
    const recent = (meta.restarts ?? []).filter((t) => t > now - 3600_000).length;
    if (recent >= 3) desiredGuest.push({ rule: "crashloop", severity: "error", message: `Mașina a căzut/repornit de ${recent} ori în ultima oră (buclă de cădere)` });
    desiredGuest.push(...backupDesired(meta, now));
    reconcile(e, desiredGuest, status === "unknown" ? ["missing"] : ["down", "reboot", "crashloop", "backup", "missing"], now); // stare necunoscută ≠ „a pornit la loc”

    if (running) {
      evalResource(e, rt, settings, now, true, r.type === "qemu");
      pushHistory(e, now);
      if (src.kind === "agent") agentExtras(e, now);
    } else reconcile(e, [], ["cpu", "mem", "agent"], now);
  }

  // ── resurse dispărute
  for (const e of [...s.entities.values()]) {
    if (e.serverId !== src.id || seen.has(e.id) || e.kind === "server") continue;
    const rt = runtime(e.id);
    rt.missingSince ??= now;
    e.status = "missing";
    reconcile(e, [{ rule: "missing", severity: "warning", message: "Resursa nu mai apare în Proxmox (ștearsă sau mutată?)" }], ["missing"], now);
    if (now - rt.missingSince > 24 * 3600_000) {
      reconcile(e, [], ["missing", "cpu", "mem", "disk", "down", "agent"], now);
      s.entities.delete(e.id);
      s.rt.delete(e.id);
      s.hist.delete(e.id);
    }
  }

  // alerte rămase în DB pentru resurse care nu mai există deloc
  if (!M.orphanChecked.has(src.id)) {
    M.orphanChecked.add(src.id);
    for (const a of [...s.alerts.values()]) if (a.entityId.startsWith(src.id + ":") && !s.entities.has(a.entityId)) resolveAlert(a.key, now, "Resursa nu mai există");
  }
}

/** Servicii căzute (systemd) și erori din jurnalul mașinii, raportate de agent. */
function agentExtras(e: Entity, now: number) {
  const rt = e.vmid != null ? getAgent(e.vmid) : undefined;
  if (!rt?.last) return;
  const desired: Desired[] = rt.last.failed.map((u) => ({ rule: `service:${u}`, severity: "error" as Severity, message: `Serviciul ${u} a căzut (stare „failed” în systemd)` }));
  reconcile(e, desired, ["service"], now);
  for (const l of takeNewLogs(rt).slice(0, 15)) {
    emit({ entityId: e.id, entityName: e.name, type: "system", severity: l.prio <= 2 ? "error" : "warning", rule: "log", message: `${l.unit || "sistem"}: ${l.msg}`, ts: l.ts });
  }
}

/* ───────────────────────────── reguli CPU / RAM / disc / agent ───────────────────────────── */

function evalResource(e: Entity, rt: Runtime, st: ReturnType<typeof store>["settings"], now: number, hasCpuMem: boolean, isQemu: boolean) {
  const s = store();
  const desired: Desired[] = [];
  const scopes: string[] = [];
  const cur = (rule: string) => s.alerts.get(`${e.id}|${rule}`)?.severity;

  if (hasCpuMem) {
    scopes.push("cpu", "mem");
    const cpu = e.cpu ?? 0;
    rt.cpuStreak = cpu >= st.cpu.warning ? rt.cpuStreak + 1 : 0;
    const cpuActive = cur("cpu");
    if (rt.cpuStreak >= st.cpuSustain || cpuActive) {
      const lvl = levelFor(cpu, st.cpu, cpuActive, st.hysteresis);
      if (lvl) desired.push({ rule: "cpu", severity: lvl, value: cpu, message: `CPU la ${cpu.toFixed(0)}% (prag ${st.cpu[lvl as keyof Thresholds]}%, ${Math.max(rt.cpuStreak, 1)} citiri la rând)` });
    }
    if (e.memPct != null) {
      const lvl = levelFor(e.memPct, st.mem, cur("mem"), st.hysteresis);
      if (lvl) desired.push({ rule: "mem", severity: lvl, value: e.memPct, message: `RAM la ${e.memPct.toFixed(0)}% (${fmtBytes(e.memUsed)} / ${fmtBytes(e.memTotal)})` });
    }
  }

  if (isQemu) {
    scopes.push("agent");
    if (rt.agent === "not-responding" && rt.agentFails >= 3)
      desired.push({ rule: "agent", severity: "warning", message: `QEMU guest agent nu răspunde (${rt.agentFails} încercări consecutive) — discul din interiorul VM nu poate fi monitorizat` });
    if (rt.agent === "ok") {
      scopes.push("disk");
      for (const f of rt.fs) {
        const rule = `disk:${f.mountpoint}`;
        const lvl = levelFor(f.pct, st.disk, cur(rule), st.hysteresis);
        if (lvl) desired.push({ rule, severity: lvl, value: f.pct, message: `Disc ${f.mountpoint} la ${f.pct.toFixed(1)}% (${fmtBytes(f.used)} / ${fmtBytes(f.total)})` });
      }
    }
  } else if (e.diskPct != null) {
    scopes.push("disk");
    const lvl = levelFor(e.diskPct, st.disk, cur("disk"), st.hysteresis);
    if (lvl) desired.push({ rule: "disk", severity: lvl, value: e.diskPct, message: `Disc la ${e.diskPct.toFixed(1)}% (${fmtBytes(e.diskUsed)} / ${fmtBytes(e.diskTotal)})` });
  }
  // prognoză: în cât timp se umple discul la ritmul actual (doar dacă nu a trecut deja de pragul critic)
  if (e.diskPct != null && e.diskPct < st.disk.critical && (!isQemu || rt.agent === "ok")) {
    scopes.push("disk-forecast");
    const f = forecastDisk(s.hist.get(e.id));
    const cur = s.alerts.get(`${e.id}|disk-forecast`)?.severity;
    const limit = cur ? 30 : 24;
    if (f && f.etaHours < limit) {
      desired.push({ rule: "disk-forecast", severity: f.etaHours < 6 ? "error" : "warning", value: f.etaHours, message: `La ritmul actual (+${f.slopePerHour.toFixed(1)}% pe oră) discul se umple în ${fmtEtaHours(f.etaHours)}` });
    }
  }
  reconcile(e, desired, scopes, now);
}

/* ───────────────────────────── task-uri Proxmox → jurnal ───────────────────────────── */

async function processTasks(src: DataSource, tasks: RawTask[], guestByVmid: Map<string, Entity>, now: number) {
  const s = store();
  const first = s.seenTasks.size === 0;
  const horizon = (first ? 3600_000 : 24 * 3600_000);
  let logsFetched = 0;
  for (const t of tasks.sort((a, b) => (a.endtime ?? 0) - (b.endtime ?? 0))) {
    if (!t.endtime || SKIP_TASKS.has(t.type) || s.seenTasks.has(t.upid)) continue;
    markTaskSeen(t.upid);
    if (t.endtime * 1000 < now - horizon) continue;
    const target = t.id && /^\d+$/.test(t.id) ? guestByVmid.get(t.id) : s.entities.get(ids.node(src.id, t.node));
    if (!target) continue;
    const status = t.status ?? "OK";
    const severity: Severity = status === "OK" ? "info" : /^WARNINGS/i.test(status) ? "warning" : "error";
    let detail: string | undefined;
    if (severity !== "info" && logsFetched < 5) {
      logsFetched++;
      const lines = await src.taskLog(t.node, t.upid);
      if (lines.length) detail = lines.join("\n");
    }
    if (t.type === "vzdump") {
      const m = getMeta(target.id);
      if (severity === "info") {
        if (m.backupFailedAt && t.endtime * 1000 > m.backupFailedAt) {
          m.backupFailedAt = null;
          m.backupFailMsg = null;
          saveMeta(target.id);
        }
      } else {
        m.backupFailedAt = t.endtime * 1000;
        m.backupFailMsg = (detail?.split("\n").filter((l) => /error|fail|eroare/i.test(l)).pop() ?? status).slice(0, 200);
        saveMeta(target.id);
      }
    }
    const label = TASK_LABEL[t.type] ?? `Task ${t.type}`;
    const message = severity === "info" ? `${label}: reușit (${t.user})` : `${label} a eșuat: ${status}`;
    emit({ entityId: target.id, entityName: target.name, type: "task", severity, rule: `task:${t.type}`, message, detail, ts: t.endtime * 1000 });
    if (SEV_RANK[severity] >= SEV_RANK.error) recordPointIncident({ entityId: target.id, entityName: target.name, rule: `task:${t.type}`, severity, message, detail }, t.endtime * 1000);
  }
}

/* ───────────────────────────── acțiuni de control: pornire / oprire / comenzi în VM ───────────────────────────── */

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

/** Mesaje în limba utilizatorului pentru erorile frecvente de la Proxmox. */
function friendly(e: unknown): string {
  const status = (e as { status?: number })?.status;
  const msg = String((e as Error)?.message ?? e);
  if (status === 403) return "Tokenul API nu are permisiunea necesară. Pentru pornire/oprire e nevoie de rolul PVEVMAdmin (sau cel puțin VM.PowerMgmt); pentru comenzi în VM și VM.GuestAgent.Unrestricted / VM.Monitor.";
  if (status === 401) return "Tokenul API este invalid sau a expirat.";
  if (/guest agent is not running|qemu-ga|agent.*not running/i.test(msg)) return "Guest agent-ul nu răspunde în VM. Verifică dacă serviciul qemu-guest-agent rulează.";
  if (/not configured|no qemu guest agent/i.test(msg)) return "Guest agent-ul nu e activat pentru această VM (Options → QEMU Guest Agent).";
  return msg.length > 300 ? msg.slice(0, 300) + "…" : msg;
}

type Target = { ok: false; res: { ok: false; status: number; error: string } } | { ok: true; e: Entity; src: DataSource; s: ReturnType<typeof store> };

function resolveTarget(entityId: string): Target {
  const s = store();
  const e = s.entities.get(entityId);
  if (!e || (e.kind !== "qemu" && e.kind !== "lxc") || e.vmid == null) return { ok: false, res: fail(404, "Mașina nu există.") };
  const src = M.sources.find((x) => x.id === e.serverId);
  if (!src) return { ok: false, res: fail(404, "Serverul nu mai e configurat.") };
  if (!src.actions)
    return {
      ok: false,
      res: fail(403, 'Acțiunile sunt dezactivate pentru acest server (modul „doar citire”). Ca să le activezi: creează un token cu rolul PVEVMAdmin și adaugă "allowActions": true la serverul din PROXMOX_SERVERS.'),
    };
  return { ok: true, e, src, s };
}

export async function powerAction(entityId: string, action: PowerAction, who: string): Promise<ActionResult> {
  const t = resolveTarget(entityId);
  if (!t.ok) return t.res;
  const { e, src, s } = t;
  if (s.pending.has(e.id)) return fail(409, "O altă acțiune este deja în curs pentru această mașină.");
  if (e.status === "unknown" || e.status === "missing") return fail(409, "Starea mașinii nu e cunoscută acum (nod sau server inaccesibil).");
  if (action === "start" && src.kind === "agent") return fail(409, "O mașină oprită nu poate fi pornită prin agent (agentul rulează în interiorul ei). Pornește-o din hipervizor (Proxmox etc.) sau fizic.");
  if (action === "start" && e.status !== "stopped") return fail(409, "Mașina nu este oprită.");
  if (action !== "start" && e.status !== "running") return fail(409, "Mașina nu rulează.");

  const label = POWER_LABEL[action];
  const now = Date.now();
  s.pending.set(e.id, { kind: action, label: label.doing, since: now });
  {
    const m = getMeta(e.id);
    if (action === "start") m.expectStartAt = now; // pornire cerută de noi: nu e „repornire singură”
    else m.expectStopAt = now; // oprire cerută de utilizator: nu o raportăm ca „cădere”
    saveMeta(e.id);
  }
  recomputeSeverity();
  touch();
  try {
    await src.power(e.node, e.vmid!, e.kind as "qemu" | "lxc", action);
  } catch (err) {
    s.pending.delete(e.id);
    if (action !== "start") {
      const m = getMeta(e.id);
      m.expectStopAt = undefined;
      saveMeta(e.id);
    }
    const msg = friendly(err);
    emit({ entityId: e.id, entityName: e.name, type: "system", severity: "error", rule: "action:power", message: `${label.label} a eșuat: ${msg}`, detail: `Cerut de ${who}` });
    recomputeSeverity();
    touch();
    return fail(502, msg);
  }
  emit({ entityId: e.id, entityName: e.name, type: "system", severity: "info", rule: "action:power", message: `${label.label} — cerut din dashboard de ${who}` });
  M.kick?.(1500); // citire rapidă ca să se vadă efectul
  return { ok: true };
}

const clip = (t: string, n = 20_000) => (t.length > n ? t.slice(0, n) + "\n… (rezultat tăiat)" : t);

export async function execAction(entityId: string, spec: { key?: string; arg?: string; command?: string }, who: string): Promise<ActionResult<{ title: string; result: ExecResult }>> {
  const t = resolveTarget(entityId);
  if (!t.ok) return t.res;
  const { e, src, s } = t;
  if (e.kind !== "qemu") return fail(400, "Comenzile în interior se pot rula doar pe mașini virtuale (QEMU), nu pe containere LXC. Pentru LXC folosește Console din Proxmox.");
  if (e.status !== "running") return fail(409, "Mașina trebuie să fie pornită ca să ruleze comenzi.");
  if (s.pending.has(e.id)) return fail(409, "O altă acțiune este deja în curs pentru această mașină.");
  const rt = runtime(e.id);
  if (rt.agent !== "ok") return fail(409, "Guest agent-ul nu răspunde în VM, deci nu pot rula comenzi.");

  let command: string;
  let title: string;
  let timeoutSec = 60;
  if (spec.key) {
    const m = MAINTENANCE_BY_KEY.get(spec.key);
    if (!m) return fail(400, "Acțiune necunoscută.");
    const built = buildCommand(m, spec.arg);
    if (built == null) return fail(400, "Numele serviciului lipsește sau conține caractere nepermise.");
    command = built;
    title = spec.arg ? `${m.title}: ${spec.arg}` : m.title;
    timeoutSec = m.timeoutSec;
  } else {
    command = (spec.command ?? "").trim();
    if (!command) return fail(400, "Scrie o comandă.");
    if (command.length > MAX_CUSTOM_COMMAND) return fail(400, `Comanda e prea lungă (maximum ${MAX_CUSTOM_COMMAND} caractere).`);
    if (command.includes("\0")) return fail(400, "Comandă invalidă.");
    title = "Comandă personalizată";
    timeoutSec = 90;
  }

  s.pending.set(e.id, { kind: "exec", label: "Rulează comanda…", since: Date.now() });
  recomputeSeverity();
  touch();
  let result: ExecResult;
  try {
    result = await src.exec(e.node, e.vmid!, command, timeoutSec);
  } catch (err) {
    s.pending.delete(e.id);
    const msg = friendly(err);
    emit({ entityId: e.id, entityName: e.name, type: "system", severity: "error", rule: "action:exec", message: `${title} nu a putut rula: ${msg}`, detail: `Cerut de ${who}\nComandă: ${command}` });
    recomputeSeverity();
    touch();
    return fail(502, msg);
  }
  s.pending.delete(e.id);
  rt.fsAt = 0; // reciteste partițiile la următoarea citire (să se vadă spațiul eliberat)
  const ok = result.exitcode === 0;
  const secs = Math.max(1, Math.round(result.durationMs / 1000));
  emit({
    entityId: e.id,
    entityName: e.name,
    type: "system",
    severity: ok ? "info" : "warning",
    rule: "action:exec",
    message: ok ? `${title} — reușit în ${secs}s, cerut de ${who}` : `${title} — terminat cu eroare (cod ${result.exitcode ?? "necunoscut"}), cerut de ${who}`,
    detail: clip([`Comandă: ${command}`, result.stdout && `--- ieșire ---\n${result.stdout}`, result.stderr && `--- erori ---\n${result.stderr}`].filter(Boolean).join("\n"), 4000),
  });
  recomputeSeverity();
  touch();
  M.kick?.(800);
  return { ok: true, title, result: { ...result, stdout: clip(result.stdout), stderr: clip(result.stderr) } };
}

/** Șterge starea „în curs” când efectul s-a văzut (sau după un timp maxim). */
function settlePending() {
  const s = store();
  const now = Date.now();
  for (const [id, p] of [...s.pending]) {
    const e = s.entities.get(id);
    const age = now - p.since;
    const done =
      !e ||
      age > 3 * 60_000 ||
      (p.kind === "start" && e.status === "running") ||
      ((p.kind === "shutdown" || p.kind === "stop") && e.status === "stopped") ||
      (p.kind === "reboot" && e.status === "running" && e.uptime != null && e.uptime * 1000 < age - 1000);
    if (done && p.kind !== "exec") s.pending.delete(id); // „exec” se șterge singur la final
  }
}

/** „Reverifică acum”: citire imediată + reciteste partițiile/agentul pentru mașina dată (sau pentru toate). */
export function refreshNow(entityId?: string): void {
  const s = store();
  for (const [id, rt] of s.rt) if (!entityId || id === entityId) rt.fsAt = 0;
  M.kick?.(200);
}

/** Activează QEMU guest agent în configurația VM-ului (în Proxmox). Se aplică după o oprire completă urmată de pornire. */
export async function enableAgent(entityId: string, who: string): Promise<ActionResult> {
  const t = resolveTarget(entityId);
  if (!t.ok) return t.res;
  const { e, src } = t;
  if (e.kind !== "qemu") return fail(400, "Agentul QEMU există doar pe mașini virtuale.");
  try {
    await src.setConfig(e.node, e.vmid!, { agent: "1" });
  } catch (err) {
    const msg = friendly(err);
    emit({ entityId: e.id, entityName: e.name, type: "system", severity: "error", rule: "action:config", message: `Activarea agentului QEMU a eșuat: ${msg}`, detail: `Cerut de ${who}` });
    return fail(502, msg);
  }
  emit({ entityId: e.id, entityName: e.name, type: "system", severity: "info", rule: "action:config", message: `Agent QEMU activat în configurația VM, cerut din dashboard de ${who}`, detail: "Se aplică după o oprire completă urmată de pornire (o repornire simplă din interior nu e suficientă). Apoi instalează qemu-guest-agent în VM." });
  refreshNow(e.id);
  return { ok: true };
}
