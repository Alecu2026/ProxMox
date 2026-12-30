"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fmtBytes, fmtDuration, fmtPct, fmtRate, fmtTime } from "@/lib/format";
import type { DetailResponse, EntitySummary, History, Settings } from "@/lib/types";
import { LineChart } from "./LineChart";
import { LogPanel } from "./LogPanel";
import { AgentCard } from "./AgentCard";
import { MaintenancePanel, PowerBar } from "./Actions";
import { Meter } from "./Panels";
import { ProblemList, type ProblemHandlers } from "./Problems";
import { useProblems } from "./useMonitor";
import type { ExecOutcome, PowerAction } from "@/lib/maintenance";
import { Ago, Bar, Icon, ICONS, SevBadge, Skeleton, StatusPill } from "./ui";

type Range = "10" | "30" | "60" | "all";
const RANGES: Array<[Range, string]> = [["10", "10 min"], ["30", "30 min"], ["60", "1 oră"], ["all", "Tot"]];
const KIND_LABEL = { qemu: "Mașină virtuală (QEMU)", lxc: "Container (LXC)", node: "Nod Proxmox", storage: "Storage", server: "Server Proxmox" } as const;
const AGENT_LABEL = { ok: "Răspunde", "not-responding": "Nu răspunde", disabled: "Dezactivat în VM", "n/a": "—" } as const;

export function DetailDrawer({
  id, summary, settings, rev, canAct, handlers, onPower, onExec, onClose, onClearLogs, onSaveEvent,
}: {
  id: string;
  summary: EntitySummary | undefined;
  settings: Settings;
  rev: number;
  canAct: boolean;
  handlers: ProblemHandlers;
  onPower: (id: string, a: PowerAction) => Promise<string | null>;
  onExec: (id: string, spec: { key?: string; arg?: string; command?: string }) => Promise<ExecOutcome>;
  onClose: () => void;
  onClearLogs: (entityId: string) => void;
  onSaveEvent: (eventId: number) => void;
}) {
  const [data, setData] = useState<DetailResponse | null>(null);
  const [missing, setMissing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<Range>("30");

  // date detaliate: se reîncarcă la fiecare schimbare de stare de pe server
  useEffect(() => {
    const ac = new AbortController();
    fetch(`/api/vm?id=${encodeURIComponent(id)}`, { cache: "no-store", signal: ac.signal })
      .then(async (r) => {
        if (r.status === 404) return setMissing(true);
        if (r.ok) {
          setMissing(false);
          setData((await r.json()) as DetailResponse);
        }
      })
      .catch(() => {});
    return () => ac.abort();
  }, [id, rev]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    panel.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const { data: probs, patchAck } = useProblems(true, rev, id);
  const drawerHandlers = useMemo<ProblemHandlers>(() => ({ ...handlers, onAck: (k, a) => { patchAck(k, a); handlers.onAck(k, a); } }), [handlers, patchAck]);

  const e = data?.entity ?? summary;
  const isGuest = e?.kind === "qemu" || e?.kind === "lxc";
  const hasCpuMem = isGuest || e?.kind === "node";
  const h = data?.history;

  // interval ales: se taie istoricul față de ultima citire (nu depinde de ceasul browserului)
  const hs = useMemo<History | undefined>(() => {
    if (!h || range === "all" || !h.t.length) return h;
    const cut = h.t[h.t.length - 1] - Number(range) * 60_000;
    const i = h.t.findIndex((x) => x >= cut);
    if (i <= 0) return h;
    return { t: h.t.slice(i), cpu: h.cpu.slice(i), mem: h.mem.slice(i), disk: h.disk.slice(i), netIn: h.netIn.slice(i), netOut: h.netOut.slice(i), diskRead: h.diskRead.slice(i), diskWrite: h.diskWrite.slice(i) };
  }, [h, range]);
  const S = useMemo(
    () =>
      hs && {
        cpu: [{ name: "CPU", color: "accent" as const, values: hs.cpu }],
        mem: [{ name: "RAM", color: "accent" as const, values: hs.mem }],
        disk: [{ name: "Disc", color: "accent" as const, values: hs.disk }],
        net: [{ name: "Intrare", color: "accent" as const, values: hs.netIn }, { name: "Ieșire", color: "series2" as const, values: hs.netOut }],
        io: [{ name: "Citire", color: "accent" as const, values: hs.diskRead }, { name: "Scriere", color: "series2" as const, values: hs.diskWrite }],
      },
    [hs],
  );

  const fsSorted = useMemo(() => [...(data?.filesystems ?? [])].sort((a, b) => b.pct - a.pct), [data?.filesystems]);

  return (
    <div className="anim-fade fixed inset-0 z-40 flex justify-end bg-black/45" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={e ? `Detalii ${e.name}` : "Detalii"} className="anim-slide bg-bg flex h-full w-full max-w-[980px] flex-col overflow-hidden shadow-2xl outline-none">
        {/* antet */}
        <div className="bg-surface border-line flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 sm:px-5">
          {e ? (
            <>
              <h2 className="m-0 truncate text-[18px] font-semibold">{e.name}</h2>
              <StatusPill status={e.status} pending={e.pending?.label} />
              {e.severity && <SevBadge sev={e.severity} />}
              <span className="text-fg3 w-full order-last text-[12.5px] sm:order-none sm:w-auto">
                {e.source === "agent" ? "Mașină cu agent" : KIND_LABEL[e.kind]}
                {e.vmid != null && ` · ID ${e.vmid}`}
                {e.source === "agent" ? (data?.agent?.hostname ? ` · ${data.agent.hostname}` : "") : <>{e.node && ` · nod ${e.node}`} · {e.serverName}</>}
              </span>
              {isGuest && (
                <div className="w-full order-last">
                  <PowerBar entity={e} canAct={canAct} onPower={(a) => onPower(e.id, a)} />
                </div>
              )}
            </>
          ) : (
            <Skeleton className="h-6 w-56" />
          )}
          <button className="btn ml-auto" onClick={onClose} aria-label="Închide detaliile (Esc)">
            <Icon d={ICONS.close} size={15} /> Închide
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          {missing && !e ? (
            <p className="text-fg2">Resursa nu mai există.</p>
          ) : !e ? (
            <div className="flex flex-col gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>
          ) : (
            <div className="flex flex-col gap-4">
              {/* fapte cheie */}
              <section className="card grid grid-cols-2 gap-x-5 gap-y-3 p-4 md:grid-cols-4" aria-label="Informații generale">
                <Fact label="Ultima citire reușită"><b className="num">{fmtTime(e.lastRead, false)}</b><span className="text-fg3"> · <Ago ts={e.lastRead} /></span></Fact>
                <Fact label="Ultima eroare">
                  {e.lastError ? (
                    <><b className="num" style={{ color: "var(--fg)" }}>{fmtTime(e.lastError.ts)}</b><span className="text-fg3"> · <Ago ts={e.lastError.ts} /></span></>
                  ) : <span className="text-fg3">nicio eroare înregistrată</span>}
                </Fact>
                <Fact label="Ultima schimbare de stare">{e.lastStateChange ? <><b className="num">{fmtTime(e.lastStateChange)}</b><span className="text-fg3"> · <Ago ts={e.lastStateChange} /></span></> : <span className="text-fg3">—</span>}</Fact>
                <Fact label="Uptime"><b className="num">{fmtDuration(e.uptime)}</b></Fact>
                {isGuest && <Fact label="vCPU"><b className="num">{e.cpus ?? "—"}</b></Fact>}
                {e.kind === "qemu" && <Fact label={e.source === "agent" ? "Agent pvmon" : "Guest agent"}><b style={{ color: e.agent === "not-responding" ? "var(--crit)" : undefined }}>{AGENT_LABEL[e.agent]}</b></Fact>}
                {e.latencyMs != null && <Fact label="Latență API"><b className="num">{e.latencyMs} ms</b></Fact>}
                {e.tags?.length ? <Fact label="Etichete"><span className="flex flex-wrap gap-1">{e.tags.map((t) => <span key={t} className="badge">{t}</span>)}</span></Fact> : null}
                {e.lastError && <div className="text-fg2 col-span-full -mt-1 text-[12.5px]"><span className="text-fg3">Mesaj ultima eroare: </span>{e.lastError.message}</div>}
              </section>

              {data?.agent && <AgentCard info={data.agent} />}

              {/* probleme + soluții */}
              <section aria-label="Probleme și soluții">
                <h3 className="m-0 mb-2 text-[14px] font-semibold">Probleme și soluții{probs ? <span className="text-fg3 num font-normal"> · {probs.problems.length}</span> : null}</h3>
                {probs ? <ProblemList problems={probs.problems} h={drawerHandlers} showEntity={false} compact /> : <Skeleton className="h-16" />}
              </section>

              {/* metrici curente */}
              {(hasCpuMem || e.kind === "storage") && (
                <section className="card grid gap-4 p-4 md:grid-cols-3" aria-label="Utilizare curentă">
                  {hasCpuMem && <Meter label="CPU" pct={e.cpu} t={settings.cpu} />}
                  {hasCpuMem && <Meter label="RAM" pct={e.memPct} t={settings.mem} extra={e.memTotal ? `${fmtBytes(e.memUsed)} / ${fmtBytes(e.memTotal)}` : undefined} />}
                  <Meter label={e.kind === "qemu" ? "Disc (max. partiție)" : "Disc"} pct={e.diskPct} t={settings.disk} ticks extra={e.diskTotal && e.diskUsed == null ? `${fmtBytes(e.diskTotal)} alocat` : e.diskTotal ? `${fmtBytes(e.diskUsed)} / ${fmtBytes(e.diskTotal)}` : undefined} />
                  {isGuest && (
                    <div className="text-fg2 num col-span-full flex flex-wrap gap-x-6 gap-y-1 text-[12.5px]">
                      <span>Rețea ↓ {fmtRate(e.netInRate)}</span><span>Rețea ↑ {fmtRate(e.netOutRate)}</span>
                      <span>Citire disc {fmtRate(e.diskReadRate)}</span><span>Scriere disc {fmtRate(e.diskWriteRate)}</span>
                    </div>
                  )}
                </section>
              )}

              {/* partiții din VM */}
              {e.kind === "qemu" && (
                <section aria-label="Partiții">
                  <h3 className="m-0 mb-2 text-[14px] font-semibold">Partiții (din interiorul VM)</h3>
                  <div className="card overflow-hidden">
                    {fsSorted.length === 0 ? (
                      <p className="text-fg3 m-0 px-4 py-3 text-[13px]">
                        {e.agent === "not-responding" ? "Guest agent-ul nu răspunde — nu pot citi partițiile." : e.agent === "disabled" ? "Guest agent-ul nu e activat pentru această VM (activează-l în Options → QEMU Guest Agent și instalează qemu-guest-agent)." : "Nu există date de partiții."}
                      </p>
                    ) : (
                      <table className="w-full border-collapse text-[13px]">
                        <thead><tr className="text-fg3 text-left text-[11.5px] uppercase"><th className="px-4 py-2 font-medium">Montare</th><th className="py-2 font-medium">Tip</th><th className="w-[38%] py-2 font-medium">Utilizare</th><th className="px-4 py-2 text-right font-medium">Folosit</th></tr></thead>
                        <tbody>
                          {fsSorted.map((f) => (
                            <tr key={f.mountpoint} className="border-line border-t">
                              <td className="px-4 py-2 font-mono text-[12.5px]">{f.mountpoint}</td>
                              <td className="text-fg3 py-2">{f.type ?? "—"}</td>
                              <td className="py-2 pr-3"><Bar pct={f.pct} t={settings.disk} ticks label={`Utilizare ${f.mountpoint}`} /></td>
                              <td className="num px-4 py-2 text-right"><b>{fmtPct(f.pct, 1)}</b> <span className="text-fg3">{fmtBytes(f.used)} / {fmtBytes(f.total)}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </section>
              )}

              {/* grafice */}
              {(hasCpuMem || e.kind === "storage") && (
                <section aria-label="Grafice" className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="m-0 mr-auto text-[14px] font-semibold">Grafice</h3>
                    {RANGES.map(([k, label]) => (
                      <button key={k} className="chip" aria-pressed={range === k} onClick={() => setRange(k)}>{label}</button>
                    ))}
                  </div>
                  <div className="card grid gap-5 p-4 md:grid-cols-2">
                    {!hs || !S ? (
                      <><Skeleton className="h-[170px]" /><Skeleton className="h-[170px]" /></>
                    ) : (
                      <>
                        {hasCpuMem && <LineChart title="CPU" t={hs.t} series={S.cpu} domain={[0, 100]} format={(v) => `${v.toFixed(0)}%`} refLines={[settings.cpu.warning]} />}
                        {hasCpuMem && <LineChart title="RAM" t={hs.t} series={S.mem} domain={[0, 100]} format={(v) => `${v.toFixed(0)}%`} refLines={[settings.mem.warning]} />}
                        <LineChart title="Disc (max. partiție)" t={hs.t} series={S.disk} domain={[0, 100]} format={(v) => `${v.toFixed(0)}%`} refLines={[settings.disk.warning, settings.disk.error, settings.disk.critical]} />
                        {isGuest && <LineChart title="Rețea" t={hs.t} series={S.net} format={fmtRate} />}
                        {isGuest && <LineChart title="I/O disc" t={hs.t} series={S.io} format={fmtRate} />}
                      </>
                    )}
                  </div>
                </section>
              )}

              {/* task-uri */}
              {data && data.tasks.length > 0 && (
                <section aria-label="Task-uri recente">
                  <h3 className="m-0 mb-2 text-[14px] font-semibold">Task-uri Proxmox recente</h3>
                  <div className="card overflow-x-auto">
                    <table className="w-full border-collapse text-[13px]">
                      <thead><tr className="text-fg3 text-left text-[11.5px] uppercase"><th className="px-4 py-2 font-medium">Tip</th><th className="py-2 font-medium">Utilizator</th><th className="py-2 font-medium">Început</th><th className="py-2 font-medium">Durată</th><th className="px-4 py-2 font-medium">Rezultat</th></tr></thead>
                      <tbody>
                        {data.tasks.slice(0, 10).map((t) => (
                          <tr key={t.upid} className="border-line border-t">
                            <td className="px-4 py-1.5 font-mono text-[12.5px]">{t.type}</td>
                            <td className="text-fg2 py-1.5">{t.user}</td>
                            <td className="num py-1.5">{fmtTime(t.start)}</td>
                            <td className="num text-fg2 py-1.5">{t.end ? fmtDuration((t.end - t.start) / 1000) : "în curs"}</td>
                            <td className="px-4 py-1.5"><span className="badge" style={{ "--c": t.status === "OK" ? "var(--ok)" : t.end ? "var(--crit)" : "var(--info)" } as CSSProperties}>{t.status === "OK" ? "OK" : t.status}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {isGuest && <MaintenancePanel entity={e} canAct={canAct} agentOk={e.agent === "ok"} agentInfo={data?.agent} onExec={(spec) => onExec(e.id, spec)} />}

              {/* jurnal */}
              <section aria-label="Jurnal">
                <h3 className="m-0 mb-2 text-[14px] font-semibold">Jurnal <span className="text-fg3 num font-normal">· ultimele {data?.events.length ?? 0} evenimente</span></h3>
                <LogPanel
                  events={data ? data.events : null}
                  showEntity={false}
                  exportName={`jurnal-${e.name}`}
                  maxHeight="46vh"
                  onSave={onSaveEvent}
                  onClear={() => {
                    setData((d) => (d ? { ...d, events: [] } : d));
                    onClearLogs(e.id);
                  }}
                />
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-fg3 mb-0.5 text-[11.5px] uppercase tracking-wide">{label}</div>
      <div className="text-[13px]">{children}</div>
    </div>
  );
}
