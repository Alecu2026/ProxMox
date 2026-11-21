"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { fmtTime } from "@/lib/format";
import { buildCommand, MAINTENANCE_BY_KEY, POWER_LABEL, type ExecOutcome, type PowerAction } from "@/lib/maintenance";
import type { BoardItem, Fix, Problem, ProblemCategory, ProblemsResponse } from "@/lib/types";
import { ConfirmDialog } from "./Actions";
import { Ago, Empty, Icon, ICONS, SEV_COLOR, SevBadge, Skeleton } from "./ui";

export interface ProblemHandlers {
  onAck: (key: string, ack: boolean) => void;
  onPower: (id: string, a: PowerAction) => Promise<string | null>;
  onExec: (id: string, spec: { key?: string; arg?: string; command?: string }) => Promise<ExecOutcome>;
  onConfig: (id: string) => Promise<string | null>;
  onRefresh: (id?: string) => Promise<void>;
  onOpen: (entityId: string) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
}

const CAT: Record<ProblemCategory, string> = {
  down: "Căzute", stopped: "Oprite", recent: "Pornite recent", space: "Spațiu pe disc", performance: "Performanță", connectivity: "Conectivitate",
  backup: "Backup", agent: "Agent QEMU", reboot: "Reporniri", storage: "Storage",
};

const RISK_LABEL = { safe: "Sigur", low: "Risc mic", medium: "Atenție" } as const;
const RISK_COLOR = { safe: "var(--ok)", low: "var(--info)", medium: "var(--warn)" } as const;

/* ───────────────────────── card de problemă ───────────────────────── */

interface Result {
  title: string;
  command: string;
  outcome: ExecOutcome;
}

function ProblemCard({ p, h, open, onToggle, showEntity }: { p: Problem; h: ProblemHandlers; open: boolean; onToggle: () => void; showEntity: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ fix: Fix; title: string; text: string; command?: string; danger: boolean } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function exec(fix: Extract<Fix, { kind: "exec" }>) {
    const m = fix.key ? MAINTENANCE_BY_KEY.get(fix.key) : undefined;
    const command = (m ? buildCommand(m, fix.arg) : null) ?? fix.command ?? "";
    setBusy(fix.id);
    setErr(null);
    const outcome = await h.onExec(p.entityId, fix.key ? { key: fix.key, arg: fix.arg } : { command });
    setBusy(null);
    setResult({ title: outcome.ok ? outcome.title : (m ? (fix.arg ? `${m.title}: ${fix.arg}` : m.title) : fix.label), command, outcome });
  }

  async function run(fix: Fix) {
    setErr(null);
    if (fix.kind === "ack") return h.onAck(fix.key, !fix.acknowledged);
    if (fix.kind === "retry") {
      setBusy(fix.id);
      await h.onRefresh(p.entityId);
      h.notify("Se reverifică… rezultatul apare în câteva secunde.");
      setTimeout(() => setBusy(null), 1500);
      return;
    }
    if (fix.kind === "power") {
      const need = POWER_LABEL[fix.action].confirm;
      if (need) return setConfirm({ fix, title: `${POWER_LABEL[fix.action].label}: ${p.entityName}?`, text: need, danger: POWER_LABEL[fix.action].danger });
      setBusy(fix.id);
      const e = await h.onPower(p.entityId, fix.action);
      setBusy(null);
      if (e) setErr(e);
      return;
    }
    if (fix.kind === "config") return setConfirm({ fix, title: "Activează agentul QEMU în Proxmox?", text: "Setează „QEMU Guest Agent = Enabled” în configurația VM. Efectul apare după o oprire completă urmată de pornire; apoi trebuie instalat pachetul qemu-guest-agent în VM.", danger: false });
    if (fix.kind === "exec") {
      const m = fix.key ? MAINTENANCE_BY_KEY.get(fix.key) : undefined;
      if (m && m.risk === "safe") return void exec(fix); // doar citire / fără risc: rulează direct
      setConfirm({ fix, title: `${m?.title ?? fix.label}${fix.arg ? `: ${fix.arg}` : ""}?`, text: m?.description ?? "", command: (m ? buildCommand(m, fix.arg) : null) ?? fix.command, danger: m?.risk === "medium" });
    }
  }

  async function confirmed() {
    if (!confirm) return;
    const fix = confirm.fix;
    setBusy(fix.id);
    setErr(null);
    if (fix.kind === "power") {
      const e = await h.onPower(p.entityId, fix.action);
      if (e) setErr(e);
    } else if (fix.kind === "config") {
      const e = await h.onConfig(p.entityId);
      if (e) setErr(e);
      else h.notify("Agentul a fost activat în configurație. Oprește complet și pornește mașina ca să se aplice.");
    } else if (fix.kind === "exec") {
      setConfirm(null);
      await exec(fix);
      return;
    }
    setBusy(null);
    setConfirm(null);
  }

  const color = p.informational ? "var(--axis)" : SEV_COLOR[p.severity];
  return (
    <article className="card overflow-hidden" style={{ borderLeft: `3px solid ${color}`, opacity: p.acknowledged ? 0.92 : 1 }} aria-label={p.title}>
      <button className="row-btn hover:bg-surface2 flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left" onClick={onToggle} aria-expanded={open}>
        <span style={{ display: "inline-block", transform: open ? "rotate(90deg)" : "none", transition: "transform .15s" }}><Icon d={ICONS.chevron} size={15} /></span>
        {p.informational ? <span className="badge">Informativ</span> : <SevBadge sev={p.severity} />}
        <h3 className="m-0 min-w-0 flex-1 text-[14.5px] font-semibold">{p.title}</h3>
        {showEntity && <span className="text-fg2 text-[13px]"><b>{p.entityName}</b> <span className="text-fg3">· {p.serverName}{p.node ? ` · ${p.node}` : ""}</span></span>}
        {p.acknowledged && <span className="badge">recunoscută</span>}
        <span className="text-fg3 num text-[12px]">{p.since ? <>din <Ago ts={p.since} /></> : null}</span>
      </button>

      {open && (
        <div className="border-line flex flex-col gap-4 border-t px-4 py-4">
          <Block title="Ce se întâmplă"><ul className="m-0 list-disc pl-5">{p.what.map((x, i) => <li key={i}>{x}</li>)}</ul></Block>
          <Block title="De ce este o problemă"><p className="m-0">{p.why}</p></Block>
          <Block title="Ce a creat-o"><ul className="m-0 list-disc pl-5">{p.cause.map((x, i) => <li key={i}>{x}</li>)}</ul></Block>
          <Block title="Cum se rezolvă, pas cu pas"><ol className="m-0 list-decimal pl-5">{p.steps.map((x, i) => <li key={i} className="mb-1">{x}</li>)}</ol></Block>

          {p.fixes.length > 0 && (
            <Block title="Rezolvă acum">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {p.fixes.map((f) => (
                  <div key={f.id} className="bg-surface2 border-line flex flex-col gap-1.5 rounded-lg border p-2.5">
                    <div className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 text-[13px] font-semibold">{f.label}</span>
                      {f.kind !== "ack" && f.kind !== "retry" && <span className="badge shrink-0" style={{ "--c": RISK_COLOR[f.risk] } as CSSProperties}>{RISK_LABEL[f.risk]}</span>}
                    </div>
                    <p className="text-fg2 m-0 text-[12px] leading-snug">{f.description}</p>
                    {"disabled" in f && f.disabled && <p className="text-fg3 m-0 text-[11.5px] italic">Indisponibil acum: {f.disabled}</p>}
                    <button className={`btn btn-sm self-start ${f.kind === "power" && f.action === "start" ? "btn-primary" : ""}`} disabled={busy != null || ("disabled" in f && !!f.disabled)} onClick={() => void run(f)}>
                      {busy === f.id ? "Se execută…" : f.kind === "ack" ? f.label : "Aplică"}
                    </button>
                  </div>
                ))}
              </div>
              {err && <p role="alert" className="text-crittext m-0 mt-2 text-[12.5px]">{err}</p>}
            </Block>
          )}

          {result && (
            <section className="border-line rounded-lg border" aria-label="Rezultat">
              <header className="bg-surface2 flex flex-wrap items-center gap-2 px-3 py-2">
                <h4 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">Rezultat: {result.title}</h4>
                {result.outcome.ok ? (
                  <span className="badge" style={{ "--c": result.outcome.result.exitcode === 0 ? "var(--ok)" : "var(--warn)" } as CSSProperties}>
                    {result.outcome.result.exitcode === 0 ? "Reușit" : `Cod ${result.outcome.result.exitcode ?? "necunoscut"}`} · {Math.max(1, Math.round(result.outcome.result.durationMs / 1000))}s
                  </span>
                ) : <span className="badge" style={{ "--c": "var(--crit)" } as CSSProperties}>Eșuat</span>}
                <button className="btn btn-sm" onClick={() => setResult(null)} aria-label="Închide rezultatul"><Icon d={ICONS.close} size={13} /></button>
              </header>
              <div className="flex flex-col gap-2 p-3">
                {!result.outcome.ok && <p role="alert" className="m-0 text-[13px]">{result.outcome.error}</p>}
                <div className="text-fg3 text-[12px]">Comandă: <code className="text-fg2 break-all">{result.command}</code></div>
                {result.outcome.ok && (
                  <pre className="bg-surface2 border-line m-0 max-h-[320px] overflow-auto rounded-lg border p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
                    {[result.outcome.result.stdout, result.outcome.result.stderr && `--- erori ---\n${result.outcome.result.stderr}`].filter(Boolean).join("\n").trim() || "(comanda nu a afișat nimic)"}
                  </pre>
                )}
              </div>
            </section>
          )}

          {p.related.length > 0 && (
            <details className="text-[12.5px]">
              <summary className="text-link cursor-pointer select-none">Ultimele evenimente ale acestei mașini ({p.related.length})</summary>
              <ul className="m-0 mt-1.5 list-none p-0">
                {p.related.map((ev) => (
                  <li key={ev.id} className="border-line flex gap-3 border-b py-1 last:border-b-0">
                    <time className="num text-fg3 w-[130px] shrink-0">{fmtTime(ev.ts)}</time>
                    <span className="text-fg2">{ev.message}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {confirm && (
        <ConfirmDialog title={confirm.title} confirmLabel="Aplică" danger={confirm.danger} busy={busy != null} onConfirm={() => void confirmed()} onCancel={() => busy == null && setConfirm(null)}>
          {confirm.text && <p className="m-0">{confirm.text}</p>}
          {confirm.command && (
            <div>
              <div className="text-fg3 mb-1 text-[12px]">Se va rula exact:</div>
              <pre className="bg-surface2 border-line m-0 overflow-x-auto rounded-lg border p-2.5 font-mono text-[12px] whitespace-pre-wrap">{confirm.command}</pre>
            </div>
          )}
        </ConfirmDialog>
      )}
    </article>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h4 className="text-fg3 m-0 mb-1.5 text-[11.5px] font-semibold tracking-wide uppercase">{title}</h4>
      <div className="text-fg text-[13px] leading-relaxed">{children}</div>
    </section>
  );
}

/* ───────────────────────── tabloul stării mașinilor ───────────────────────── */

function BoardColumn({ title, hint, color, items, empty, onOpen, onStart }: { title: string; hint: string; color: string; items: BoardItem[]; empty: string; onOpen: (id: string) => void; onStart?: (id: string) => Promise<void> }) {
  const [starting, setStarting] = useState<string | null>(null);
  return (
    <section className="card flex min-w-0 flex-col p-3" style={{ borderTop: `3px solid ${color}` }} aria-label={title}>
      <h3 className="m-0 flex items-baseline gap-2 text-[13.5px] font-semibold">{title}<span className="num text-fg3 text-[13px] font-normal">{items.length}</span></h3>
      <p className="text-fg3 m-0 mb-2 text-[11.5px] leading-snug">{hint}</p>
      {items.length === 0 ? (
        <p className="text-fg3 m-0 text-[12.5px]">{empty}</p>
      ) : (
        <ul className="m-0 flex max-h-[240px] list-none flex-col gap-1 overflow-y-auto p-0">
          {items.map((it) => (
            <li key={it.entityId} className="flex items-center gap-2">
              <button className="row-btn hover:bg-surface2 min-w-0 flex-1 cursor-pointer rounded-md px-1.5 py-1 text-left" onClick={() => onOpen(it.entityId)}>
                <div className="truncate text-[13px] font-semibold">{it.name} <span className="text-fg3 text-[11px] font-normal">{it.kind === "lxc" ? "CT" : "VM"} · {it.node}</span></div>
                <div className="text-fg3 truncate text-[11.5px]">{it.note}</div>
              </button>
              {onStart && it.canStart && (
                <button className="btn btn-sm shrink-0" disabled={starting === it.entityId} onClick={async () => { setStarting(it.entityId); await onStart(it.entityId); setTimeout(() => setStarting(null), 2500); }}>
                  {starting === it.entityId ? "…" : "Pornește"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function StatusBoard({ board, h }: { board: ProblemsResponse["board"]; h: ProblemHandlers }) {
  const start = async (id: string) => {
    const e = await h.onPower(id, "start");
    if (e) h.notify(e, "error");
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Starea mașinilor">
      <BoardColumn title="Căzute" hint="Oprite neașteptat (nu de tine)." color="var(--crit)" items={board.down} empty="Nicio mașină căzută." onOpen={h.onOpen} onStart={start} />
      <BoardColumn title="Oprite" hint="Mașini care nu rulează acum." color="var(--axis)" items={board.stopped} empty="Toate mașinile rulează." onOpen={h.onOpen} onStart={start} />
      <BoardColumn title="Pornite recent" hint="Au pornit în ultimele 24 de ore." color="var(--ok)" items={board.recent} empty="Nicio pornire în ultimele 24 h." onOpen={h.onOpen} />
      <BoardColumn title="Reporniri neașteptate" hint="Căderi/reporniri în ultimele 24 de ore." color="var(--warn)" items={board.reboots} empty="Nicio repornire neașteptată." onOpen={h.onOpen} />
    </div>
  );
}

/* ───────────────────────── lista de probleme (filtre) ───────────────────────── */

export function ProblemList({ problems, h, showEntity = true, compact = false }: { problems: Problem[]; h: ProblemHandlers; showEntity?: boolean; compact?: boolean }) {
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const [touched, setTouched] = useState(false);
  // prima problemă gravă se deschide singură cât timp nu ai interacționat; recunoașterea ei nu o închide,
  // iar dacă apare o problemă nouă și nu era nimic deschis, se deschide aceea
  const [autoKey, setAutoKey] = useState<string | null>(null);
  if (!touched && (autoKey == null || !problems.some((p) => p.key === autoKey))) {
    const next = problems.find((p) => !p.informational && !p.acknowledged)?.key ?? null;
    if (next !== autoKey) setAutoKey(next);
  }
  const isOpen = (k: string) => openKeys.has(k) || (!touched && k === autoKey);
  const toggle = (k: string) => {
    const wasOpen = isOpen(k);
    // la prima interacțiune „înghețăm” starea curentă (inclusiv cardul deschis automat)
    setOpenKeys((cur) => {
      const n = new Set(touched ? cur : autoKey ? [autoKey, ...cur] : cur);
      if (wasOpen) n.delete(k);
      else n.add(k);
      return n;
    });
    setTouched(true);
  };
  if (!problems.length) return <div className="card"><Empty icon={<span className="text-ok"><Icon d={ICONS.check} size={26} /></span>}>{compact ? "Nicio problemă pentru această mașină." : "Nu există probleme. Totul funcționează normal."}</Empty></div>;
  return (
    <div className="flex flex-col gap-2.5">
      {problems.map((p) => <ProblemCard key={p.key} p={p} h={h} open={isOpen(p.key)} onToggle={() => toggle(p.key)} showEntity={showEntity} />)}
    </div>
  );
}

export function ProblemsPanel({ data, h }: { data: ProblemsResponse | null; h: ProblemHandlers }) {
  const [cat, setCat] = useState<ProblemCategory | "all">("all");
  const [info, setInfo] = useState(true);
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.problems.filter((p) => (info || !p.informational) && (cat === "all" || p.category === cat) && (!needle || `${p.entityName} ${p.title} ${p.summary}`.toLowerCase().includes(needle)));
  }, [data, cat, info, q]);

  const cats = useMemo(() => {
    const c = new Map<ProblemCategory, number>();
    data?.problems.filter((p) => info || !p.informational).forEach((p) => c.set(p.category, (c.get(p.category) ?? 0) + 1));
    return [...c.entries()].sort((a, b) => b[1] - a[1]);
  }, [data, info]);

  if (!data)
    return <div className="flex flex-col gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>;

  const active = data.problems.filter((p) => !p.informational);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Starea mașinilor" className="flex flex-col gap-2">
        <h2 className="m-0 text-[15px] font-semibold">Starea mașinilor</h2>
        <StatusBoard board={data.board} h={h} />
      </section>

      <section aria-label="Probleme" className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 mr-auto text-[15px] font-semibold">Probleme <span className="text-fg3 num font-normal">· {active.length} active{data.problems.length > active.length ? ` + ${data.problems.length - active.length} informative` : ""}</span></h2>
          <input className="input w-[200px]" placeholder="Filtrează…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filtrează problemele" />
          <label className="text-fg2 flex cursor-pointer items-center gap-1.5 text-[13px]"><input type="checkbox" checked={info} onChange={(e) => setInfo(e.target.checked)} /> și informative (oprite, agent)</label>
          <button className="btn btn-sm" disabled={!active.some((p) => !p.acknowledged)} onClick={() => active.filter((p) => !p.acknowledged && p.alertKey).forEach((p) => h.onAck(p.alertKey!, true))}>
            <Icon d={ICONS.check} size={13} /> Recunoaște toate
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button className="chip" aria-pressed={cat === "all"} onClick={() => setCat("all")}>Toate <span className="num opacity-70">{data.problems.filter((p) => info || !p.informational).length}</span></button>
          {cats.map(([k, n]) => <button key={k} className="chip" aria-pressed={cat === k} onClick={() => setCat(k)}>{CAT[k]} <span className="num opacity-70">{n}</span></button>)}
        </div>
        <ProblemList problems={list} h={h} />
      </section>
    </div>
  );
}
