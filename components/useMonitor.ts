"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ExecOutcome, PowerAction } from "@/lib/maintenance";
import type { AccountStatus } from "@/lib/accounts-types";
import { SEV_RANK, type ActiveAlert, type AgentRecord, type Incident, type LogEvent, type ProblemsResponse, type Settings, type StateResponse } from "@/lib/types";
import { hasPush, notifSupport, showSystemNotification, subscribePush, unsubscribePush, useNotifPermission } from "./pwa";

/** Mesaj scurt pentru utilizator după o apăsare pe un buton de tip comutator. */
export interface Feedback {
  text: string;
  kind: "ok" | "error";
}

export interface Toast {
  id: number;
  ev: LogEvent;
}

export interface Prefs {
  sound: boolean;
  desktop: boolean;
}

function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function lsSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* ignorat */
  }
}
export const storage = { get: lsGet, set: lsSet };

/* preferințe în localStorage, citite prin useSyncExternalStore (fără setState în efecte, fără mismatch la hidratare) */
const prefSubs = new Set<() => void>();
const prefSubscribe = (cb: () => void) => {
  prefSubs.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    prefSubs.delete(cb);
    window.removeEventListener("storage", cb);
  };
};
export function setPref(key: string, value: string) {
  lsSet(key, value);
  prefSubs.forEach((f) => f());
}
export function usePref<T extends string>(key: string, def: T, allowed: readonly T[]): [T, (v: T) => void] {
  const v = useSyncExternalStore(
    prefSubscribe,
    () => {
      const x = lsGet(key);
      return x && (allowed as readonly string[]).includes(x) ? (x as T) : def;
    },
    () => def,
  );
  return [v, useCallback((n: T) => setPref(key, n), [key])];
}

const hashSubscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};
/** id-ul entității selectate, din #vm=... (permite link direct și butonul Înapoi) */
export function useSelectedFromHash(): string | null {
  const h = useSyncExternalStore(hashSubscribe, () => location.hash, () => "");
  const m = /^#vm=(.+)$/.exec(h);
  return m ? decodeURIComponent(m[1]) : null;
}
export function clearHash() {
  history.replaceState(null, "", location.pathname + location.search);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

let audioCtx: AudioContext | null = null;
function beep(level: "error" | "critical") {
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const tones = level === "critical" ? [880, 660, 880] : [660, 520];
    tones.forEach((f, i) => {
      const o = ctx.createOscillator();
      const gain = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.15);
      o.connect(gain).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.16);
    });
  } catch {
    /* audio indisponibil */
  }
}

async function post(url: string, body: unknown, method = "POST"): Promise<Response> {
  return fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export function useMonitor() {
  const [state, setState] = useState<StateResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const cursor = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const intervalRef = useRef(3000);
  const toastSeq = useRef(0);
  const [flash, setFlash] = useState<{ id: number; text: string; kind: "ok" | "error" } | null>(null);
  const flashSeq = useRef(0);

  const handleEvents = useCallback((s: StateResponse) => {
    if (cursor.current == null) {
      cursor.current = s.latestSeq; // prima încărcare: nu inundăm cu notificări vechi
      return;
    }
    const fresh = s.recentEvents.filter((e) => e.id > cursor.current! && e.ts > Date.now() - 3 * 60_000);
    cursor.current = Math.max(cursor.current, s.latestSeq);
    if (!fresh.length) return;
    const show = fresh.filter((e) => e.type === "resolved" || SEV_RANK[e.severity] >= SEV_RANK.warning);
    if (show.length) {
      setToasts((t) => [...t, ...show.map((ev) => ({ id: ++toastSeq.current, ev }))].slice(-5));
    }
    const loud = fresh.filter((e) => e.type !== "resolved" && SEV_RANK[e.severity] >= SEV_RANK.error);
    if (loud.length) {
      const worst = loud.some((e) => e.severity === "critical") ? "critical" : "error";
      if (lsGet("pvmon.sound") === "1") beep(worst);
      if (lsGet("pvmon.desktop") === "1" && typeof Notification !== "undefined" && Notification.permission === "granted") {
        void hasPush().then((push) => {
          if (push) return; // le trimite deja serverul; aici ar fi dublate
          for (const e of loud.slice(0, 3)) {
            void showSystemNotification(`${e.severity === "critical" ? "🔴" : "🟠"} ${e.entityName}`, e.message, { tag: `pvmon-${e.entityId}-${e.rule}`, url: `/#vm=${encodeURIComponent(e.entityId)}` });
          }
        });
      }
    }
  }, []);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const ac = new AbortController();
    inflight.current = ac;
    try {
      const res = await fetch("/api/state", { cache: "no-store", signal: ac.signal });
      if (res.status === 401) {
        window.location.replace("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const s = (await res.json()) as StateResponse;
      intervalRef.current = Math.max(1500, Math.min(5000, s.pollIntervalMs / 2));
      setOffline(false);
      handleEvents(s);
      setState((prev) => (prev && prev.rev === s.rev ? prev : s));
    } catch (e) {
      if ((e as Error).name !== "AbortError") setOffline(true);
    }
  }, [handleEvents]);

  useEffect(() => {
    let stopped = false;
    const loop = async () => {
      // în fundal nu mai citim, ca să nu consumăm degeaba; excepție: cu notificările pornite, ca să te poată anunța și când nu te uiți
      if (!document.hidden || lsGet("pvmon.desktop") === "1") await load();
      if (!stopped) timer.current = setTimeout(loop, offline ? 3000 : intervalRef.current);
    };
    void loop();
    const onVis = () => {
      if (!document.hidden) {
        if (timer.current) clearTimeout(timer.current);
        void loop();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      if (timer.current) clearTimeout(timer.current);
      inflight.current?.abort();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load, offline]);

  // titlul taburilor: (n) = alerte nerecunoscute de nivel eroare/critic
  useEffect(() => {
    const n = state?.alerts.filter((a) => !a.acknowledged && SEV_RANK[a.severity] >= SEV_RANK.error).length ?? 0;
    document.title = n ? `(${n}) Proxmox Monitor` : "Proxmox Monitor";
  }, [state]);

  /* ── toast-uri ── */
  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((x) => x.slice(1)), toasts[0].ev.severity === "critical" ? 14_000 : 8_000);
    return () => clearTimeout(t);
  }, [toasts]);
  const dismissToast = useCallback((id: number) => setToasts((x) => x.filter((t) => t.id !== id)), []);

  /* ── preferințe ── */
  const [soundPref] = usePref<"0" | "1">("pvmon.sound", "0", ["0", "1"]);
  const [desktopPref] = usePref<"0" | "1">("pvmon.desktop", "0", ["0", "1"]);
  const perm = useNotifPermission();
  const prefs: Prefs = {
    sound: soundPref === "1",
    // „pornit” = ai ales asta ȘI browserul chiar îți permite; altfel iconița ar minți
    desktop: desktopPref === "1" && perm === "granted",
  };
  const setSound = useCallback((on: boolean): Feedback => {
    setPref("pvmon.sound", on ? "1" : "0");
    if (on) beep("error"); // gest utilizator → deblochează audio + confirmare
    return on
      ? { text: "Sunetul e pornit: auzi un semnal la alertele de eroare și critice.", kind: "ok" }
      : { text: "Sunetul e oprit.", kind: "ok" };
  }, []);
  const setDesktop = useCallback(async (on: boolean): Promise<Feedback> => {
    if (!on) {
      setPref("pvmon.desktop", "0");
      await unsubscribePush();
      return { text: "Notificările sunt oprite.", kind: "ok" };
    }
    const sup = notifSupport();
    if (sup === "needs-install") return { text: "Pe iPhone/iPad notificările merg doar din aplicația instalată: Distribuie → „Adaugă pe ecranul principal”, apoi deschide aplicația de acolo.", kind: "error" };
    if (sup === "insecure") return { text: "Notificările cer conexiune securizată. Deschide dashboard-ul pe adresa care începe cu https://.", kind: "error" };
    if (sup === "unsupported") return { text: "Acest browser nu suportă notificări.", kind: "error" };
    if (Notification.permission === "denied") return { text: "Notificările sunt blocate pentru acest site. Permite-le din setările browserului (lângă adresă → Permisiuni) și apasă din nou.", kind: "error" };
    const result = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (result !== "granted") return { text: "Nu ai permis notificările, deci rămân oprite.", kind: "error" };
    setPref("pvmon.desktop", "1");
    if (await subscribePush(true)) return { text: "Notificările sunt pornite, și cu aplicația închisă. Ți-am trimis una de test.", kind: "ok" };
    const shown = await showSystemNotification("Notificările funcționează", "Primești alerte de eroare și critice. Aceasta e doar o notificare de test.", { tag: "pvmon-test" });
    return shown ? { text: "Notificările sunt pornite. Ți-am trimis una de test.", kind: "ok" } : { text: "Notificările sunt pornite, dar telefonul nu a afișat cea de test. Verifică setările de notificări ale aplicației.", kind: "error" };
  }, []);

  // reabonare tăcută (după o nouă autentificare sau dacă browserul a schimbat abonamentul)
  useEffect(() => {
    if (prefs.desktop) void subscribePush();
  }, [prefs.desktop]);

  /* ── acțiuni cu update optimist (UI instant, serverul confirmă în fundal) ── */
  const patchAlerts = (alerts: ActiveAlert[], match: (a: ActiveAlert) => boolean, ack: boolean) => alerts.map((a) => (match(a) ? { ...a, acknowledged: ack } : a));

  const ackAlert = useCallback(
    async (key: string, ack = true, entityId?: string) => {
      setState((s) => {
        if (!s) return s;
        const alerts = patchAlerts(s.alerts, (a) => (key === "all" || a.key === key) && (!entityId || a.entityId === entityId), ack);
        const entities = s.entities.map((e) => {
          const mine = alerts.filter((a) => a.entityId === e.id && !a.acknowledged);
          const sev = mine.reduce<ActiveAlert["severity"] | null>((w, a) => (w == null || SEV_RANK[a.severity] > SEV_RANK[w] ? a.severity : w), null);
          return e.severity === sev ? e : { ...e, severity: sev };
        });
        return { ...s, alerts, entities };
      });
      const r = await post("/api/alerts", { action: ack ? "ack" : "unack", key, entityId }).catch(() => null);
      if (!r?.ok) void load();
    },
    [load],
  );

  const clearLogs = useCallback(
    async (entityId?: string) => {
      setState((s) => (s ? { ...s, recentEvents: entityId ? s.recentEvents.filter((e) => e.entityId !== entityId) : [] } : s));
      const r = await post("/api/logs", { action: "clear", entityId }).catch(() => null);
      if (!r?.ok) void load();
    },
    [load],
  );

  const saveSettings = useCallback(async (next: Settings): Promise<string | null> => {
    const r = await post("/api/settings", next, "PUT").catch(() => null);
    if (!r) return "Nu mă pot conecta la server";
    if (!r.ok) return ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "Salvare eșuată";
    setState((s) => (s ? { ...s, settings: next } : s));
    return null;
  }, []);

  /* ── mesaj scurt de confirmare (acțiuni) ── */
  const showFlash = useCallback((text: string, kind: "ok" | "error" = "ok") => setFlash({ id: ++flashSeq.current, text, kind }), []);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(t);
  }, [flash]);

  /* ── control: pornire / oprire / comenzi în VM (serverul validează tot) ── */
  const power = useCallback(
    async (id: string, action: PowerAction): Promise<string | null> => {
      const r = await post("/api/vm/action", { id, action }).catch(() => null);
      if (!r) return "Nu mă pot conecta la server";
      if (r.ok) {
        showFlash("Comanda a fost trimisă. Starea se actualizează în câteva secunde.");
        void load();
        setTimeout(() => void load(), 2500);
        return null;
      }
      return ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "Acțiune eșuată";
    },
    [load, showFlash],
  );
  const exec = useCallback(
    async (id: string, spec: { key?: string; arg?: string; command?: string }): Promise<ExecOutcome> => {
      const r = await post("/api/vm/exec", { id, ...spec }).catch(() => null);
      if (!r) return { ok: false, error: "Nu mă pot conecta la server" };
      const j = (await r.json().catch(() => null)) as (ExecOutcome & { error?: string }) | null;
      void load();
      setTimeout(() => void load(), 2500);
      if (r.ok && j && j.ok) return j;
      return { ok: false, error: (j && "error" in j && j.error) || "Comanda a eșuat" };
    },
    [load],
  );

  const config = useCallback(
    async (id: string): Promise<string | null> => {
      const r = await post("/api/vm/config", { id, action: "enable-agent" }).catch(() => null);
      if (!r) return "Nu mă pot conecta la server";
      if (r.ok) {
        void load();
        return null;
      }
      return ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "Acțiune eșuată";
    },
    [load],
  );
  /** „Reverifică acum”: serverul face o citire imediată; noi reîncărcăm de două ori ca să se vadă rezultatul. */
  const refresh = useCallback(
    async (id?: string) => {
      await post("/api/refresh", { id }).catch(() => null);
      setTimeout(() => void load(), 900);
      setTimeout(() => void load(), 3000);
    },
    [load],
  );

  const logout = useCallback(async () => {
    await unsubscribePush();
    await post("/api/auth/logout", {}).catch(() => null);
    window.location.replace("/login");
  }, []);

  return { state, offline, toasts, dismissToast, flash, showFlash, prefs, setSound, setDesktop, ackAlert, clearLogs, saveSettings, power, exec, config, refresh, logout, reload: load };
}

/* ───────── date încărcate la cerere (incidente / jurnal) ───────── */

/** fetch cu anulare + reîncărcare la schimbarea lui `trigger` / periodic; setState doar în callback-uri asincrone. */
function useFetched<T>(url: string | null, trigger: unknown, intervalMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    const ac = new AbortController();
    fetch(url, { cache: "no-store", signal: ac.signal })
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .then((j) => j && setData(j))
      .catch(() => {});
    return () => ac.abort();
  }, [url, trigger, tick]);
  useEffect(() => {
    if (!url || !intervalMs) return;
    const t = setInterval(() => setTick((x) => x + 1), intervalMs);
    return () => clearInterval(t);
  }, [url, intervalMs]);
  const reload = useCallback(() => setTick((x) => x + 1), []);
  return { data, setData, reload };
}

export function useIncidents(active: boolean, rev: number | undefined) {
  const { data, setData, reload } = useFetched<{ incidents: Incident[] }>(active ? "/api/incidents" : null, rev, 8000);
  const list = data?.incidents ?? null;
  const act = useCallback(
    async (action: string, id?: string, eventId?: number) => {
      setData((d) => {
        if (!d) return d;
        const l = d.incidents;
        if (action === "delete") return { incidents: l.filter((i) => i.id !== id) };
        if (action === "clearResolved") return { incidents: l.filter((i) => i.resolvedAt == null) };
        if (action === "ack" || action === "unack") return { incidents: l.map((i) => (i.id === id ? { ...i, acknowledged: action === "ack", acknowledgedAt: action === "ack" ? Date.now() : null } : i)) };
        return d;
      });
      await post("/api/incidents", { action, id, eventId }).catch(() => null);
      reload();
    },
    [setData, reload],
  );
  return { list, act, reload };
}

export function useEvents(entityId: string | null, active: boolean, latestSeq: number | undefined) {
  const q = entityId ? `?entityId=${encodeURIComponent(entityId)}&limit=1500` : "?limit=1500";
  const { data, setData, reload } = useFetched<{ events: LogEvent[] }>(active ? `/api/events${q}` : null, latestSeq);
  const setEvents = useCallback((e: LogEvent[]) => setData({ events: e }), [setData]);
  return { events: data?.events ?? null, setEvents, reload };
}

/** Probleme + soluții. `patchAck` actualizează lista local imediat (confirmarea de la server vine în fundal). */
export function useProblems(active: boolean, rev: number | undefined, entityId?: string): { data: ProblemsResponse | null; patchAck: (key: string, ack: boolean) => void } {
  const url = active ? `/api/problems${entityId ? `?entityId=${encodeURIComponent(entityId)}` : ""}` : null;
  const { data, setData } = useFetched<ProblemsResponse>(url, rev);
  const patchAck = useCallback(
    (key: string, ack: boolean) => setData((d) => (d ? { ...d, problems: d.problems.map((p) => (p.alertKey === key ? { ...p, acknowledged: ack, fixes: p.fixes.map((f) => (f.kind === "ack" && f.key === key ? { ...f, acknowledged: ack, label: ack ? "Reactivează alerta" : "Recunoaște (am văzut)" } : f)) } : p)) } : d)),
    [setData],
  );
  return { data, patchAck };
}

export function useAgents(active: boolean, rev: number | undefined) {
  const { data, setData, reload } = useFetched<{ agents: AgentRecord[] }>(active ? "/api/agents" : null, rev, 6000);
  const remove = useCallback(
    async (id: number) => {
      setData((d) => (d ? { agents: d.agents.filter((a) => a.id !== id) } : d));
      await fetch("/api/agents", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => null);
      reload();
    },
    [setData, reload],
  );
  return { list: data?.agents ?? null, reload, remove };
}

export function useAccount(): { account: AccountStatus | null; reload: () => void } {
  const { data, reload } = useFetched<AccountStatus>("/api/account", 0);
  return { account: data, reload };
}
