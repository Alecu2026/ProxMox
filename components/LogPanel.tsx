"use client";

import { memo, useDeferredValue, useMemo, useState } from "react";
import { fmtTime } from "@/lib/format";
import { SEV_RANK, type LogEvent, type Severity } from "@/lib/types";
import { Empty, Icon, ICONS, SEV_COLOR, SEV_LABEL, SevIcon, Skeleton } from "./ui";

export function download(filename: string, content: string, mime = "application/json") {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const LEVELS: Severity[] = ["critical", "error", "warning", "info"];
const PAGE = 150;

const Row = memo(function Row({ ev, showEntity, onSave, onOpen }: { ev: LogEvent; showEntity: boolean; onSave?: (id: number) => void; onOpen?: (entityId: string) => void }) {
  const [open, setOpen] = useState(false);
  const color = SEV_COLOR[ev.severity];
  const resolved = ev.type === "resolved";
  return (
    <li className="cv-auto border-line border-b last:border-b-0" style={{ containIntrinsicSize: "auto 40px" }}>
      <div className="hover:bg-surface2 group flex items-start gap-2.5 px-3 py-2">
        <span className="mt-0.5 shrink-0" style={{ color: resolved ? "var(--ok)" : color }} title={resolved ? "Rezolvat" : SEV_LABEL[ev.severity]}>
          {resolved ? <Icon d={ICONS.check} size={13} /> : <SevIcon sev={ev.severity} size={13} />}
        </span>
        <time className="num text-fg3 w-[132px] shrink-0 pt-px text-[12px]" dateTime={new Date(ev.ts).toISOString()}>
          {fmtTime(ev.ts)}
        </time>
        <div className="min-w-0 flex-1 text-[13px]">
          {showEntity && (
            <button className="row-btn text-fg2 mr-2 cursor-pointer font-semibold hover:underline" onClick={() => onOpen?.(ev.entityId)}>
              {ev.entityName}
            </button>
          )}
          <span className="break-words">{ev.message}</span>
          {ev.detail && (
            <button className="text-link ml-2 cursor-pointer text-[12px] hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "ascunde detalii" : "detalii"}
            </button>
          )}
          {open && ev.detail && <pre className="bg-surface2 border-line mt-1.5 overflow-x-auto rounded-lg border p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">{ev.detail}</pre>}
        </div>
        {onSave && SEV_RANK[ev.severity] >= SEV_RANK.warning && ev.type !== "resolved" && (
          <button className="btn btn-sm shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" onClick={() => onSave(ev.id)} title="Salvează în incidente (nu se șterge la clear)">
            <Icon d={ICONS.pin} size={13} /> Salvează
          </button>
        )}
      </div>
    </li>
  );
});

export function LogPanel({
  events, showEntity, onClear, onSave, onOpen, exportName, maxHeight,
}: {
  events: LogEvent[] | null;
  showEntity: boolean;
  onClear: () => void;
  onSave?: (eventId: number) => void;
  onOpen?: (entityId: string) => void;
  exportName: string;
  maxHeight?: string;
}) {
  const [levels, setLevels] = useState<Set<Severity>>(new Set(LEVELS));
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [confirm, setConfirm] = useState(false);
  const dq = useDeferredValue(q);

  const rows = useMemo(() => {
    if (!events) return [];
    const needle = dq.trim().toLowerCase();
    const out: LogEvent[] = [];
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (!levels.has(e.severity)) continue;
      if (needle && !(e.message.toLowerCase().includes(needle) || e.entityName.toLowerCase().includes(needle) || (e.detail ?? "").toLowerCase().includes(needle))) continue;
      out.push(e);
    }
    return out.sort((a, b) => b.ts - a.ts);
  }, [events, levels, dq]);

  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, error: 0, warning: 0, info: 0 };
    events?.forEach((e) => c[e.severity]++);
    return c;
  }, [events]);

  const toggle = (l: Severity) =>
    setLevels((cur) => {
      const n = new Set(cur);
      if (n.has(l)) n.delete(l);
      else n.add(l);
      return n;
    });

  function doClear() {
    if (!confirm) {
      setConfirm(true);
      setTimeout(() => setConfirm(false), 4000);
      return;
    }
    setConfirm(false);
    onClear();
  }

  const exportJson = () => download(`${exportName}.json`, JSON.stringify(rows, null, 2));
  const exportTxt = () =>
    download(`${exportName}.txt`, rows.map((e) => `${fmtTime(e.ts)}  [${e.severity.toUpperCase()}]  ${e.entityName}: ${e.message}${e.detail ? "\n    " + e.detail.replace(/\n/g, "\n    ") : ""}`).join("\n"), "text/plain");

  return (
    <div className="flex min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <span className="text-fg3 pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2">
            <Icon d={ICONS.search} size={14} />
          </span>
          <input className="input w-full !pl-8" placeholder="Caută în jurnal…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Caută în jurnal" />
        </div>
        {LEVELS.map((l) => (
          <button key={l} className="chip" aria-pressed={levels.has(l)} onClick={() => toggle(l)}>
            <span style={{ color: levels.has(l) ? undefined : SEV_COLOR[l] }}>
              <SevIcon sev={l} size={11} />
            </span>
            {SEV_LABEL[l]} <span className="num opacity-70">{counts[l]}</span>
          </button>
        ))}
        <span className="mx-1 hidden h-5 w-px bg-[var(--line)] sm:block" />
        <button className="btn btn-sm" onClick={exportTxt} disabled={!rows.length} title="Descarcă .txt">
          <Icon d={ICONS.download} size={13} /> TXT
        </button>
        <button className="btn btn-sm" onClick={exportJson} disabled={!rows.length} title="Descarcă .json">
          <Icon d={ICONS.download} size={13} /> JSON
        </button>
        <button className={`btn btn-sm ${confirm ? "btn-primary !bg-crit" : "btn-danger"}`} onClick={doClear} disabled={!events?.length} title="Șterge jurnalul (alertele active și incidentele salvate rămân)">
          <Icon d={ICONS.trash} size={13} /> {confirm ? "Confirmă ștergerea" : "Șterge jurnalul"}
        </button>
      </div>

      <div className="card overflow-hidden" style={{ boxShadow: "none" }}>
        {events === null ? (
          <div className="flex flex-col gap-2 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-5" style={{ width: `${60 + ((i * 13) % 35)}%` }} />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <Empty>{events.length ? "Niciun eveniment nu corespunde filtrelor." : "Jurnalul e gol. Evenimentele noi apar aici automat."}</Empty>
        ) : (
          <ul className="m-0 list-none overflow-y-auto p-0" style={{ maxHeight: maxHeight ?? "60vh" }}>
            {rows.slice(0, limit).map((e) => (
              <Row key={e.id} ev={e} showEntity={showEntity} onSave={onSave} onOpen={onOpen} />
            ))}
            {rows.length > limit && (
              <li className="p-3 text-center">
                <button className="btn btn-sm" onClick={() => setLimit((l) => l + PAGE * 2)}>
                  Arată încă {Math.min(PAGE * 2, rows.length - limit)} din {rows.length - limit} rămase
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
