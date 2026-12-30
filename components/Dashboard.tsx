"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fmtBytes, fmtDuration } from "@/lib/format";
import { SEV_RANK, type ActiveAlert, type EntitySummary, type Settings } from "@/lib/types";
import { AddMachineDialog, AgentsPanel } from "./AddMachine";
import { SecurityDialog } from "./Security";
import { DetailDrawer } from "./DetailDrawer";
import { FleetCharts, type Bucket } from "./FleetCharts";
import { LogPanel } from "./LogPanel";
import { HelpDialog, IncidentsPanel, InfraPanel, Meter, SettingsModal } from "./Panels";
import { ProblemsPanel, type ProblemHandlers } from "./Problems";
import { clearHash, useEvents, useIncidents, useMonitor, useAccount, useAgents, usePref, useProblems, useSelectedFromHash, type Feedback } from "./useMonitor";
import { MobileMenu, type MenuItem } from "./MobileMenu";
import { promptInstall, useInstall } from "./pwa";
import { Ago, Empty, Icon, ICONS, SEV_COLOR, SevBadge, SevIcon, Skeleton, Sparkline, StatusPill } from "./ui";

type Tab = "machines" | "infra" | "alerts" | "log" | "incidents";
type View = "cards" | "table";
type StatusFilter = "all" | "issues" | "running" | "stopped";
type Sort = "severity" | "name" | "cpu" | "mem" | "disk";

const sevRank = (e: EntitySummary) => (e.severity ? SEV_RANK[e.severity] : -1);

/* ───────────────────────── card mașină ───────────────────────── */

const MachineCard = memo(function MachineCard({ e, s, alert, onOpen }: { e: EntitySummary; s: Settings; alert?: ActiveAlert; onOpen: (id: string) => void }) {
  return (
    <button
      className="card row-btn cv-auto flex cursor-pointer flex-col gap-3 p-3.5 text-left transition-transform hover:-translate-y-px"
      style={{ borderLeft: `3px solid ${e.severity ? SEV_COLOR[e.severity] : e.status === "running" ? "var(--ok)" : "var(--axis)"}`, containIntrinsicSize: "auto 210px" }}
      onClick={() => onOpen(e.id)}
      aria-label={`${e.name}, deschide detalii`}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[14.5px] font-semibold">{e.name}</span>
            <span className="text-fg3 shrink-0 rounded border border-line px-1 text-[10.5px] font-semibold">{e.source === "agent" ? "AGENT" : e.kind === "lxc" ? "CT" : "VM"}</span>
          </div>
          <div className="text-fg3 truncate text-[12px]">
            {e.source === "agent" ? "mașină cu agent" : <>{e.vmid != null && `#${e.vmid} · `}{e.node} · {e.serverName}</>}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusPill status={e.status} pending={e.pending?.label} />
          {e.severity && <SevBadge sev={e.severity} />}
        </div>
      </div>

      {alert && (
        <p className="text-fg2 m-0 flex items-start gap-1.5 text-[12px] leading-snug">
          <span className="mt-0.5 shrink-0" style={{ color: SEV_COLOR[alert.severity] }}><SevIcon sev={alert.severity} size={12} /></span>
          <span className="line-clamp-2">{alert.message}</span>
        </p>
      )}

      <div className="flex flex-col gap-2">
        <Meter label="CPU" pct={e.cpu} t={s.cpu} />
        <Meter label="RAM" pct={e.memPct} t={s.mem} />
        <Meter label={e.kind === "qemu" && e.agent !== "ok" && e.status === "running" ? (e.diskTotal ? `Disc · ${fmtBytes(e.diskTotal)} alocat` : "Disc (fără agent)") : "Disc"} pct={e.diskPct} t={s.disk} ticks />
      </div>

      <div className="text-fg3 num flex items-center gap-2 text-[11.5px]">
        <Sparkline values={e.spark} />
        <div className="ml-auto text-right leading-snug">
          <div>{e.status === "running" ? `uptime ${fmtDuration(e.uptime)}` : e.lastStateChange ? <>oprit <Ago ts={e.lastStateChange} /></> : "—"}</div>
          <div>citit <Ago ts={e.lastRead} />{e.lastError && <> · eroare <Ago ts={e.lastError.ts} /></>}</div>
        </div>
      </div>
    </button>
  );
});

/* ───────────────────────── tabel mașini ───────────────────────── */

const pctCell = (v: number | null, t: { warning: number; error: number; critical: number }) => {
  const c = v == null ? "var(--fg-3)" : v >= t.critical ? "var(--crit)" : v >= t.error ? "var(--err)" : v >= t.warning ? "var(--warn)" : "var(--fg)";
  return <span className="num font-medium" style={{ color: v != null && v >= t.warning ? undefined : c }}>{v == null ? "—" : `${v.toFixed(0)}%`}</span>;
};

function MachineTable({ list, s, onOpen }: { list: EntitySummary[]; s: Settings; onOpen: (id: string) => void }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[860px] border-collapse text-[13px]">
        <thead>
          <tr className="text-fg3 border-line border-b text-left text-[11.5px] uppercase">
            {["Stare", "Nume", "Nod / server", "CPU", "RAM", "Disc", "Uptime", "Ultima citire", "Ultima eroare", "Alerte"].map((h) => (
              <th key={h} className="px-3 py-2.5 font-medium whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.id} className="border-line hover:bg-surface2 cursor-pointer border-b last:border-b-0" onClick={() => onOpen(e.id)} style={{ borderLeft: `3px solid ${e.severity ? SEV_COLOR[e.severity] : "transparent"}` }}>
              <td className="px-3 py-2"><StatusPill status={e.status} pending={e.pending?.label} /></td>
              <td className="px-3 py-2"><button className="row-btn cursor-pointer text-left font-semibold" onClick={(ev) => { ev.stopPropagation(); onOpen(e.id); }}>{e.name}</button> <span className="text-fg3 text-[11.5px]">{e.kind === "lxc" ? "CT" : "VM"} {e.vmid}</span></td>
              <td className="text-fg2 px-3 py-2">{e.source === "agent" ? "agent" : `${e.node} · ${e.serverName}`}</td>
              <td className="px-3 py-2">{pctCell(e.cpu, s.cpu)}</td>
              <td className="px-3 py-2">{pctCell(e.memPct, s.mem)}</td>
              <td className="px-3 py-2">{pctCell(e.diskPct, s.disk)}</td>
              <td className="num text-fg2 px-3 py-2 whitespace-nowrap">{e.status === "running" ? fmtDuration(e.uptime) : "—"}</td>
              <td className="num text-fg2 px-3 py-2 whitespace-nowrap"><Ago ts={e.lastRead} /></td>
              <td className="num px-3 py-2 whitespace-nowrap">{e.lastError ? <span title={e.lastError.message}><Ago ts={e.lastError.ts} /></span> : <span className="text-fg3">—</span>}</td>
              <td className="px-3 py-2">{e.severity ? <SevBadge sev={e.severity} label={String(e.activeAlerts)} /> : e.activeAlerts ? <span className="text-fg3 text-[12px]">{e.activeAlerts} recunoscute</span> : <span className="text-fg3">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ───────────────────────── KPI ───────────────────────── */

function Kpi({ label, value, sub, color, onClick }: { label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={`card flex flex-col gap-0.5 p-3.5 text-left ${onClick ? "row-btn cursor-pointer hover:bg-surface2" : ""}`} onClick={onClick} style={color ? ({ borderTop: `3px solid ${color}` } as CSSProperties) : undefined}>
      <span className="text-fg3 text-[11.5px] font-medium uppercase tracking-wide">{label}</span>
      <span className="num text-[26px] leading-tight font-semibold">{value}</span>
      <span className="text-fg2 num text-[12px]">{sub}</span>
    </Tag>
  );
}

/* ───────────────────────── pagina ───────────────────────── */

export default function Dashboard() {
  const m = useMonitor();
  const { state } = m;
  const [tab, changeTab] = usePref<Tab>("pvmon.tab", "machines", ["machines", "infra", "alerts", "log", "incidents"]);
  const [view, changeView] = usePref<View>("pvmon.view", "cards", ["cards", "table"]);
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q);
  const [serverF, setServerF] = useState("all");
  const [statusF, setStatusF] = useState<StatusFilter>("all");
  const [kindF, setKindF] = useState<"all" | "qemu" | "lxc">("all");
  const [sort, setSort] = useState<Sort>("severity");
  const selected = useSelectedFromHash();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [secOpen, setSecOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const install = useInstall();
  const { account, reload: reloadAccount } = useAccount();
  const [nag, setNag] = usePref<"1" | "0">("pvmon.2fa-nag", "1", ["1", "0"]);
  const [theme, setTheme] = usePref<"auto" | "light" | "dark">("pvmon.theme", "auto", ["auto", "light", "dark"]);
  const [chartsPref, setChartsPref] = usePref<"show" | "hide">("pvmon.charts", "show", ["show", "hide"]);
  const [onboard, setOnboard] = usePref<"1" | "0">("pvmon.onboard", "1", ["1", "0"]);
  const searchRef = useRef<HTMLInputElement>(null);

  // tema: auto = după sistem; light/dark = alegerea ta (scriptul din layout o aplică înainte de prima randare)
  useEffect(() => {
    if (theme === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // „/” = caută
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && el && !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !el.isContentEditable) {
        ev.preventDefault();
        changeTab("machines");
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changeTab]);

  const open = useCallback((id: string) => {
    location.hash = `vm=${encodeURIComponent(id)}`;
  }, []);
  const close = clearHash;

  const incidents = useIncidents(tab === "incidents", state?.rev);
  const agents = useAgents(tab === "infra", state?.rev);
  const { data: problems, patchAck } = useProblems(tab === "alerts", state?.rev);
  const { ackAlert, power, exec, config, refresh, showFlash } = m;
  const handlers = useMemo<ProblemHandlers>(
    () => ({ onAck: (k, a) => { patchAck(k, a); void ackAlert(k, a); }, onPower: power, onExec: exec, onConfig: config, onRefresh: refresh, onOpen: open, notify: showFlash }),
    [ackAlert, patchAck, power, exec, config, refresh, open, showFlash],
  );
  const events = useEvents(null, tab === "log", state?.latestSeq);

  const machines = useMemo(() => state?.entities.filter((e) => e.kind === "qemu" || e.kind === "lxc") ?? [], [state?.entities]);

  const filtered = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    const l = machines.filter((e) => {
      if (serverF !== "all" && e.serverId !== serverF) return false;
      if (kindF !== "all" && e.kind !== kindF) return false;
      if (statusF === "issues" && !(e.severity || e.status === "unknown" || e.status === "missing")) return false;
      if (statusF === "running" && e.status !== "running") return false;
      if (statusF === "stopped" && e.status !== "stopped") return false;
      if (needle && !`${e.name} ${e.vmid} ${e.node} ${e.serverName} ${e.tags?.join(" ") ?? ""}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    const by: Record<Sort, (a: EntitySummary, b: EntitySummary) => number> = {
      severity: (a, b) => sevRank(b) - sevRank(a) || a.name.localeCompare(b.name),
      name: (a, b) => a.name.localeCompare(b.name),
      cpu: (a, b) => (b.cpu ?? -1) - (a.cpu ?? -1),
      mem: (a, b) => (b.memPct ?? -1) - (a.memPct ?? -1),
      disk: (a, b) => (b.diskPct ?? -1) - (a.diskPct ?? -1),
    };
    return l.sort(by[sort]);
  }, [machines, serverF, kindF, statusF, dq, sort]);

  const kpi = useMemo(() => {
    const running = machines.filter((e) => e.status === "running").length;
    const stopped = machines.filter((e) => e.status === "stopped").length;
    const alerts = state?.alerts ?? [];
    const un = alerts.filter((a) => !a.acknowledged);
    const c = (s: ActiveAlert["severity"]) => un.filter((a) => a.severity === s).length;
    const nodes = state?.entities.filter((e) => e.kind === "node") ?? [];
    return { running, stopped, total: machines.length, crit: c("critical"), err: c("error"), warn: c("warning"), unacked: un.length, nodesOn: nodes.filter((n) => n.status === "online").length, nodes: nodes.length };
  }, [machines, state?.alerts, state?.entities]);

  const realServers = useMemo(() => state?.servers.filter((x) => x.kind !== "agent" && x.id !== "dc") ?? [], [state?.servers]);
  const agentMachines = useMemo(() => state?.entities.filter((e) => e.source === "agent" && e.kind === "qemu") ?? [], [state?.entities]);

  const alertByEntity = useMemo(() => {
    const m = new Map<string, ActiveAlert>();
    for (const a of state?.alerts ?? []) if (!a.acknowledged && !m.has(a.entityId)) m.set(a.entityId, a); // lista vine sortată după gravitate
    return m;
  }, [state?.alerts]);

  const pickBucket = (b: Bucket) => setStatusF(b === "ok" ? "running" : b === "stopped" ? "stopped" : "issues");

  const sel = selected ? state?.entities.find((e) => e.id === selected) : undefined;
  const settings = state?.settings;

  // fiecare apăsare pe un comutator dă un răspuns vizibil (mai ales pe telefon, unde textul din butoane lipsește)
  const feedback = (f: Feedback) => m.showFlash(f.text, f.kind);
  const cycleTheme = () => setTheme(theme === "auto" ? "light" : theme === "light" ? "dark" : "auto");
  const themeLabel = theme === "auto" ? "automată (sistem)" : theme === "light" ? "luminoasă" : "întunecată";
  const menuItems: MenuItem[] = [
    { key: "add", label: "Adaugă mașină", hint: "Conectează o mașină nouă prin agent", icon: "M12 5v14M5 12h14", onSelect: () => setAddOpen(true) },
    ...(install.standalone ? [] : [{ key: "install", label: "Instalează aplicația", hint: "O pui pe ecranul principal, ca pe orice aplicație", icon: ICONS.download, onSelect: () => void promptInstall().then(feedback) }]),
    { key: "settings", label: "Setări", hint: "Praguri de alertare, parolă, 2FA", icon: ICONS.settings, onSelect: () => settings && setSettingsOpen(true) },
    { key: "theme", label: `Temă: ${themeLabel}`, hint: "Apasă ca să schimbi", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18", onSelect: cycleTheme },
    { key: "help", label: "Ghid rapid", icon: "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4M12 17.5h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", onSelect: () => setHelpOpen(true) },
    { key: "logout", label: "Ieșire", icon: ICONS.logout, onSelect: () => void m.logout(), danger: true },
  ];

  const TABS: Array<[Tab, string, number | null]> = [
    ["machines", "Mașini", state ? machines.length : null],
    ["infra", "Infrastructură", null],
    ["alerts", "Probleme", kpi.unacked || null],
    ["log", "Jurnal", null],
    ["incidents", "Incidente", state?.openIncidents || null],
  ];

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 px-3 pb-10 sm:px-5">
      {/* ── antet ── */}
      <header className="bg-bg/90 sticky top-0 z-30 -mx-3 flex items-center gap-2 px-3 py-3 backdrop-blur sm:-mx-5 sm:flex-wrap sm:gap-x-3 sm:gap-y-2 sm:px-5">
        <div className="bg-accent grid size-9 shrink-0 place-items-center rounded-xl text-white" aria-hidden>
          <Icon d="M3 4h18v6H3zM3 14h18v6H3zM7 7h.01M7 17h.01" size={18} />
        </div>
        <div className="mr-auto min-w-0">
          <h1 className="m-0 truncate text-[17px] leading-tight font-semibold">Proxmox Monitor</h1>
          <p className="text-fg3 num m-0 flex items-center gap-1.5 text-[12px] whitespace-nowrap">
            <span className="live-dot" style={{ "--c": m.offline ? "var(--crit)" : "var(--ok)" } as CSSProperties} />
            {m.offline ? "Conexiune pierdută — reîncerc…" : state?.lastPollAt ? <>citit <Ago ts={state.lastPollAt} /></> : "se conectează…"}
            {state?.mode === "demo" && <span className="badge" style={{ "--c": "var(--warn)" } as CSSProperties}>DEMO</span>}
            {state?.persistence === "degraded" && <span className="badge" style={{ "--c": "var(--err)" } as CSSProperties} title="Baza de date nu răspunde; datele se păstrează în memorie și se scriu când revine.">fără salvare în DB</span>}
          </p>
        </div>
        <button className="btn btn-toggle shrink-0" onClick={() => feedback(m.setSound(!m.prefs.sound))} aria-pressed={m.prefs.sound} aria-label="Sunet la alerte" title="Sunet la alertele de eroare și critice">
          <Icon d={m.prefs.sound ? ICONS.sound : ICONS.mute} /> <span className="hidden sm:inline">Sunet {m.prefs.sound ? "pornit" : "oprit"}</span>
        </button>
        <button className="btn btn-toggle shrink-0" onClick={() => void m.setDesktop(!m.prefs.desktop).then(feedback)} aria-pressed={m.prefs.desktop} aria-label="Notificări" title="Notificări de sistem la alertele de eroare și critice">
          <Icon d={m.prefs.desktop ? ICONS.bell : ICONS.bellOff} /> <span className="hidden sm:inline">Notificări {m.prefs.desktop ? "pornite" : "oprite"}</span>
        </button>
        <button className="btn hide-mobile" onClick={cycleTheme} title={`Temă: ${themeLabel} — apasă ca să schimbi`} aria-label="Schimbă tema">
          <Icon d={theme === "dark" ? "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" : theme === "light" ? "M12 3v2M12 19v2M5 12H3M21 12h-2M6.3 6.3 4.9 4.9M19.1 19.1l-1.4-1.4M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z" : "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18"} />
        </button>
        <button className="btn hide-mobile" onClick={() => setHelpOpen(true)} title="Ghid rapid">
          <Icon d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4M12 17.5h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z" /> <span className="hidden sm:inline">Ghid</span>
        </button>
        {install.canPrompt && !install.standalone && (
          <button className="btn hide-mobile" onClick={() => void promptInstall().then(feedback)} title="Instalează aplicația pe acest dispozitiv">
            <Icon d={ICONS.download} /> <span className="hidden lg:inline">Instalează</span>
          </button>
        )}
        <button className="btn btn-primary hide-mobile" onClick={() => setAddOpen(true)} title="Conectează o mașină nouă prin agent">
          <Icon d="M12 5v14M5 12h14" /> <span className="hidden sm:inline">Adaugă mașină</span>
        </button>
        <button className="btn hide-mobile" onClick={() => setSettingsOpen(true)} disabled={!settings} title="Setări: praguri de alertare, parolă, 2FA">
          <Icon d={ICONS.settings} /> <span className="hidden sm:inline">Setări</span>
        </button>
        <button className="btn hide-mobile" onClick={() => setSecOpen(true)} title="Securitate cont: 2FA și parolă" aria-label="Securitate cont">
          <Icon d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /> <span className="hidden lg:inline">Securitate</span>
        </button>
        <button className="btn hide-mobile" onClick={() => void m.logout()} title="Deconectare">
          <Icon d={ICONS.logout} /> <span className="hidden sm:inline">Ieșire</span>
        </button>
        {/* telefon: restul acțiunilor sunt în meniu, cu text lângă iconițe */}
        <button className="btn show-mobile shrink-0" onClick={() => setMenuOpen(true)} aria-label="Meniu" aria-haspopup="dialog">
          <Icon d="M4 6h16M4 12h16M4 18h16" size={18} />
        </button>
      </header>

      <main className="flex flex-1 flex-col gap-4">
      {/* ── starea generală, în cuvinte simple ── */}
      {state && (
        <section
          className="anim-rise flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3"
          role={kpi.crit ? "alert" : "status"}
          style={{
            borderColor: `color-mix(in srgb, ${kpi.crit ? "var(--crit)" : kpi.err ? "var(--err)" : kpi.warn ? "var(--warn)" : "var(--ok)"} 55%, transparent)`,
            background: `color-mix(in srgb, ${kpi.crit ? "var(--crit)" : kpi.err ? "var(--err)" : kpi.warn ? "var(--warn)" : "var(--ok)"} 10%, var(--surface))`,
          }}
        >
          {kpi.unacked === 0 ? (
            <>
              <span className="bg-ok grid size-8 shrink-0 place-items-center rounded-full text-white"><Icon d={ICONS.check} size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">Totul funcționează normal</div>
                <div className="text-fg2 text-[12.5px]">{kpi.running} din {kpi.total} mașini pornite · nicio alertă nouă · verificat <Ago ts={state.lastPollAt} /></div>
              </div>
            </>
          ) : (
            <>
              <SevBadge sev={kpi.crit ? "critical" : kpi.err ? "error" : "warning"} label={`${kpi.unacked} ${kpi.unacked === 1 ? "alertă" : "alerte"}`} />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">{kpi.unacked === 1 ? "O alertă are nevoie de atenția ta" : `${kpi.unacked} alerte au nevoie de atenția ta`}</div>
                <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-0.5 p-0 text-[12.5px]">
                  {state.alerts.filter((a) => !a.acknowledged).slice(0, 3).map((a) => (
                    <li key={a.key} className="min-w-0 truncate">
                      <button className="row-btn cursor-pointer font-semibold hover:underline" onClick={() => open(a.entityId)}>{a.entityName}</button>
                      <span className="text-fg2"> — {a.message}</span>
                    </li>
                  ))}
                  {kpi.unacked > 3 && <li className="text-fg2">+{kpi.unacked - 3} altele</li>}
                </ul>
              </div>
              <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                <button className="btn btn-sm" onClick={() => changeTab("alerts")}>Vezi problemele</button>
                <button className="btn btn-sm" onClick={() => void m.ackAlert("all", true)}>Recunoaște toate</button>
              </div>
            </>
          )}
        </section>
      )}

      {account && account.persistent && !account.totpEnabled && nag === "1" && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/50 bg-warn/10 px-4 py-2.5 text-[13px]">
          <span className="w-full min-w-0 sm:w-auto sm:flex-1"><b>Contul tău nu are autentificare în doi pași.</b> Dacă dashboard-ul e pe internet, activeaz-o: fără ea, doar parola te desparte de controlul tuturor mașinilor.</span>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-sm btn-primary" onClick={() => setSecOpen(true)}>Activează 2FA</button>
            <button className="btn btn-sm" onClick={() => setNag("0")}>Mai târziu</button>
          </div>
        </div>
      )}

      {state?.configError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-2.5 text-[13px]" style={{ borderColor: "color-mix(in srgb, var(--crit) 55%, transparent)", background: "color-mix(in srgb, var(--crit) 10%, var(--surface))" }}>
          <SevBadge sev="critical" label="Configurare" />
          <span className="min-w-0 flex-1 basis-48">{state.configError} Aplicația rulează în modul DEMO până corectezi <code>.env.local</code> și repornești.</span>
          <button className="btn btn-sm" onClick={() => setHelpOpen(true)}>Vezi ghidul</button>
        </div>
      )}

      {/* ── demo: invitație la conectare ── */}
      {state?.mode === "demo" && onboard === "1" && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line bg-surface px-4 py-2.5 text-[13px]">
          <span className="text-fg2 w-full min-w-0 sm:w-auto sm:flex-1">Vezi <b className="text-fg">date demo</b>. Adaugă o mașină a ta (un agent mic trimite datele) sau conectează Proxmox ca să monitorizezi lucruri reale.</span>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-sm btn-primary" onClick={() => setAddOpen(true)}>Adaugă mașina ta</button>
            <button className="btn btn-sm" onClick={() => setHelpOpen(true)}>Conectare Proxmox</button>
            <button className="btn btn-sm" onClick={() => void fetch("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "leave" }) }).then(() => refresh())}>Ieși din demo</button>
            <button className="btn btn-sm" onClick={() => setOnboard("0")} aria-label="Ascunde">Ascunde</button>
          </div>
        </div>
      )}

      {/* ── KPI ── */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Sumar">
        {!state ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[92px]" />)
        ) : (
          <>
            <Kpi label="Mașini" value={kpi.total} sub={<>{kpi.running} pornite · {kpi.stopped} oprite</>} color="var(--accent)" onClick={() => { changeTab("machines"); setStatusF("all"); }} />
            <Kpi
              label="Alerte nerecunoscute"
              value={kpi.unacked}
              color={kpi.crit ? "var(--crit)" : kpi.err ? "var(--err)" : kpi.warn ? "var(--warn)" : "var(--ok)"}
              sub={kpi.unacked ? <>{kpi.crit} critice · {kpi.err} erori · {kpi.warn} avertizări</> : "totul în regulă"}
              onClick={() => changeTab("alerts")}
            />
            <Kpi label={realServers.length ? "Servere / noduri" : "Mașini cu agent"} value={realServers.length ? <>{realServers.filter((s) => s.ok).length}<span className="text-fg3 text-[16px]">/{realServers.length}</span></> : <>{agentMachines.filter((e) => e.status === "running").length}<span className="text-fg3 text-[16px]">/{agentMachines.length}</span></>} sub={<>{kpi.nodesOn}/{kpi.nodes} noduri online</>} color={state.servers.every((s) => s.ok) ? "var(--ok)" : "var(--crit)"} onClick={() => changeTab("infra")} />
            <Kpi label="Incidente deschise" value={state.openIncidents} sub="salvate automat (eroare/critic)" color={state.openIncidents ? "var(--err)" : "var(--ok)"} onClick={() => changeTab("incidents")} />
          </>
        )}
      </section>

      {/* ── taburi ── */}
      <nav className="border-line -mb-1 flex gap-1 overflow-x-auto border-b" role="tablist" aria-label="Secțiuni">
        {TABS.map(([k, label, n]) => (
          <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => changeTab(k)}>
            {label}
            {n != null && n > 0 && <span className="num rounded-full px-1.5 text-[11px] font-semibold" style={{ background: k === "alerts" || k === "incidents" ? "var(--crit)" : "var(--surface-3)", color: k === "alerts" || k === "incidents" ? "#fff" : "var(--fg-2)" }}>{n}</span>}
          </button>
        ))}
      </nav>

      {/* ── conținut ── */}
      {!state || !settings ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[200px]" />)}
        </div>
      ) : (
        <>
          {tab === "machines" && (
            <section className="flex flex-col gap-3" aria-label="Mașini virtuale">
              {machines.length > 0 && (
                <div className="flex flex-col gap-2">
                  <button className="text-fg2 hover:text-fg row-btn flex w-fit cursor-pointer items-center gap-1.5 text-[12.5px] font-medium" onClick={() => setChartsPref(chartsPref === "show" ? "hide" : "show")} aria-expanded={chartsPref === "show"}>
                    <span style={{ display: "inline-block", transform: chartsPref === "show" ? "rotate(90deg)" : "none", transition: "transform .15s" }}><Icon d={ICONS.chevron} size={14} /></span>
                    Grafice de ansamblu
                  </button>
                  {chartsPref === "show" && <FleetCharts machines={machines} settings={settings} onOpen={open} onPickBucket={pickBucket} />}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1 sm:max-w-[340px]">
                  <span className="text-fg3 pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"><Icon d={ICONS.search} size={14} /></span>
                  <input ref={searchRef} className="input w-full !pl-8" placeholder="Caută mașină… (apasă /)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Caută mașini" />
                </div>
                {state.servers.length > 1 && (
                  <select className="input" value={serverF} onChange={(e) => setServerF(e.target.value)} aria-label="Server">
                    <option value="all">Toate serverele</option>
                    {state.servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                )}
                {(["all", "issues", "running", "stopped"] as StatusFilter[]).map((k) => (
                  <button key={k} className="chip" aria-pressed={statusF === k} onClick={() => setStatusF(k)}>
                    {{ all: "Toate", issues: "Cu probleme", running: "Pornite", stopped: "Oprite" }[k]}
                  </button>
                ))}
                <select className="input" value={kindF} onChange={(e) => setKindF(e.target.value as typeof kindF)} aria-label="Tip">
                  <option value="all">VM + CT</option>
                  <option value="qemu">Doar VM</option>
                  <option value="lxc">Doar CT</option>
                </select>
                <select className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sortare">
                  <option value="severity">Sortare: gravitate</option>
                  <option value="name">Sortare: nume</option>
                  <option value="cpu">Sortare: CPU</option>
                  <option value="mem">Sortare: RAM</option>
                  <option value="disk">Sortare: disc</option>
                </select>
                <div className="ml-auto flex gap-1">
                  <button className="btn btn-sm" aria-pressed={view === "cards"} onClick={() => changeView("cards")} style={view === "cards" ? { background: "var(--surface-3)" } : undefined} title="Carduri"><Icon d={ICONS.grid} size={14} /></button>
                  <button className="btn btn-sm" aria-pressed={view === "table"} onClick={() => changeView("table")} style={view === "table" ? { background: "var(--surface-3)" } : undefined} title="Tabel"><Icon d={ICONS.list} size={14} /></button>
                </div>
              </div>

              {machines.length === 0 ? (
                <div className="card flex flex-col items-center gap-3 px-4 py-10 text-center">
                  <p className="m-0 text-[15px] font-semibold">{state.lastPollAt ? "Nicio mașină încă" : "Se face prima citire…"}</p>
                  <p className="text-fg2 m-0 max-w-[60ch] text-[13px]">Adaugă prima mașină: rulezi o singură linie pe ea și începe să trimită date (CPU, RAM, disc, servicii, erori). Apoi o poți controla de aici.</p>
                  <div className="flex gap-2"><button className="btn btn-primary" onClick={() => setAddOpen(true)}>Adaugă o mașină</button><button className="btn" onClick={() => setHelpOpen(true)}>Conectare Proxmox</button></div>
                </div>
              ) : filtered.length === 0 ? (
                <div className="card"><Empty>Nicio mașină nu corespunde filtrelor.</Empty></div>
              ) : view === "cards" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {filtered.map((e) => <MachineCard key={e.id} e={e} s={settings} alert={alertByEntity.get(e.id)} onOpen={open} />)}
                </div>
              ) : (
                <MachineTable list={filtered} s={settings} onOpen={open} />
              )}
            </section>
          )}

          {tab === "infra" && (
            <div className="flex flex-col gap-6">
              <AgentsPanel list={agents.list} onAdd={() => setAddOpen(true)} onOpen={open} onDelete={agents.remove} />
              <InfraPanel servers={state.servers} entities={state.entities} settings={settings} onOpen={open} />
            </div>
          )}

          {tab === "alerts" && <ProblemsPanel data={problems} h={handlers} />}

          {tab === "log" && (
            <section className="flex flex-col gap-2" aria-label="Jurnal global">
              <div>
                <h2 className="m-0 text-[15px] font-semibold">Jurnal global</h2>
                <p className="text-fg3 m-0 text-[12.5px]">Toate evenimentele din toate mașinile. „Șterge jurnalul” nu afectează alertele active sau incidentele salvate.</p>
              </div>
              <LogPanel
                events={events.events}
                showEntity
                exportName="jurnal-proxmox"
                maxHeight="64vh"
                onOpen={open}
                onSave={(id) => void incidents.act("saveEvent", undefined, id)}
                onClear={() => {
                  events.setEvents([]);
                  void m.clearLogs();
                }}
              />
            </section>
          )}

          {tab === "incidents" && <IncidentsPanel list={incidents.list} onAct={(a, id) => void incidents.act(a, id)} onOpen={open} />}
        </>
      )}

      </main>

      {/* ── detalii ── */}
      {selected && settings && state && (
        <DetailDrawer
          key={selected}
          id={selected}
          summary={sel}
          settings={settings}
          rev={state.rev}
          onClose={close}
          canAct={state.servers.find((x) => x.id === sel?.serverId)?.actions ?? false}
          handlers={handlers}
          onPower={m.power}
          onExec={m.exec}
          onClearLogs={(id) => void m.clearLogs(id)}
          onSaveEvent={(id) => void incidents.act("saveEvent", undefined, id)}
        />
      )}

      {menuOpen && <MobileMenu items={menuItems} onClose={() => setMenuOpen(false)} />}
      {secOpen && <SecurityDialog account={account} onChanged={reloadAccount} onClose={() => setSecOpen(false)} />}
      {addOpen && <AddMachineDialog demo={state?.mode === "demo"} onClose={() => setAddOpen(false)} onOpenMachine={open} />}
      {helpOpen && <HelpDialog demo={state?.mode === "demo"} onClose={() => setHelpOpen(false)} />}

      {settingsOpen && settings && <SettingsModal settings={settings} onSave={m.saveSettings} onClose={() => setSettingsOpen(false)} onAccount={() => { setSettingsOpen(false); setSecOpen(true); }} />}

      {/* ── toast-uri ── */}
      <div role="region" aria-label="Notificări" className="pointer-events-none fixed right-3 bottom-3 z-50 flex w-[min(380px,calc(100vw-24px))] flex-col gap-2" aria-live="polite">
        {m.flash && (
          <div key={m.flash.id} role="status" className="card anim-rise pointer-events-auto p-3 text-[13px]" style={{ borderLeft: `3px solid ${m.flash.kind === "ok" ? "var(--ok)" : "var(--crit)"}` }}>
            {m.flash.text}
          </div>
        )}
        {m.toasts.map((t) => (
          <div key={t.id} className="card anim-rise pointer-events-auto flex items-start gap-2.5 p-3" style={{ borderLeft: `3px solid ${t.ev.type === "resolved" ? "var(--ok)" : SEV_COLOR[t.ev.severity]}` }}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                {t.ev.type === "resolved" ? <span className="badge" style={{ "--c": "var(--ok)" } as CSSProperties}>Rezolvat</span> : <SevBadge sev={t.ev.severity} />}
                <button className="row-btn cursor-pointer truncate font-semibold hover:underline" onClick={() => { open(t.ev.entityId); m.dismissToast(t.id); }}>{t.ev.entityName}</button>
              </div>
              <p className="text-fg2 m-0 mt-1 text-[12.5px] break-words">{t.ev.message}</p>
            </div>
            <button className="btn btn-sm !px-1.5" onClick={() => m.dismissToast(t.id)} aria-label="Închide"><Icon d={ICONS.close} size={13} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
