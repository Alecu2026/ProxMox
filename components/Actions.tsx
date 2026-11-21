"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MAINTENANCE, MAX_CUSTOM_COMMAND, POWER_LABEL, type ExecOutcome, type MaintenanceAction, type PowerAction } from "@/lib/maintenance";
import type { AgentInfo, Entity } from "@/lib/types";
import { Icon } from "./ui";

/* ───────────────────────── dialog de confirmare ───────────────────────── */

export function ConfirmDialog({
  title, children, confirmLabel, danger, busy, onConfirm, onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onCancel} onClick={(e) => e.target === ref.current && !busy && onCancel()} className="card m-auto w-[min(520px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="border-b border-line px-5 py-3.5">
        <h2 className="m-0 text-[16px] font-semibold">{title}</h2>
      </div>
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed">{children}</div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
        <button className="btn" onClick={onCancel} disabled={busy}>Anulează</button>
        <button className="btn btn-primary" style={danger ? { background: "#b42a2a" } : undefined} onClick={onConfirm} disabled={busy}>
          {busy ? "Se trimite…" : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

function ResultDialog({ title, outcome, command, onClose }: { title: string; outcome: ExecOutcome; command: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const r = outcome.ok ? outcome.result : null;
  const good = r?.exitcode === 0;
  const text = r ? [r.stdout, r.stderr && `--- erori ---\n${r.stderr}`].filter(Boolean).join("\n") : "";
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} className="card m-auto w-[min(720px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center gap-2 border-b border-line px-5 py-3.5">
        <h2 className="m-0 min-w-0 flex-1 truncate text-[16px] font-semibold">{title}</h2>
        {r ? (
          <span className="badge" style={{ "--c": good ? "var(--ok)" : "var(--warn)" } as CSSProperties}>
            {good ? "Reușit" : `Cod ${r.exitcode ?? "necunoscut"}`} · {Math.max(1, Math.round(r.durationMs / 1000))}s
          </span>
        ) : (
          <span className="badge" style={{ "--c": "var(--crit)" } as CSSProperties}>Eșuat</span>
        )}
      </div>
      <div className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto px-5 py-4 text-[13px]">
        {!outcome.ok && <p role="alert" className="m-0 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2">{outcome.error}</p>}
        <div className="text-fg3 text-[12px]">Comandă: <code className="text-fg2 break-all">{command}</code></div>
        {r && (
          <pre className="bg-surface2 border-line m-0 overflow-x-auto rounded-lg border p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
            {text.trim() ? text : "(comanda nu a afișat nimic)"}
            {r.truncated ? "\n… (ieșire tăiată de Proxmox)" : ""}
          </pre>
        )}
        {r && <p className="text-fg3 m-0 text-[12px]">Spațiul eliberat apare în partiții la următoarea citire (câteva secunde).</p>}
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3">
        <button className="btn btn-primary" onClick={onClose}>Închide</button>
      </div>
    </dialog>
  );
}

/* ───────────────────────── pornire / oprire / repornire ───────────────────────── */

const POWER_ICON: Record<PowerAction, string> = {
  start: "M6 4l14 8-14 8z",
  reboot: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5",
  shutdown: "M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0",
  stop: "M6 6h12v12H6z",
};

export function PowerBar({
  entity, canAct, onPower,
}: {
  entity: Pick<Entity, "name" | "status" | "pending" | "kind" | "source">;
  canAct: boolean;
  onPower: (a: PowerAction) => Promise<string | null>;
}) {
  const [confirm, setConfirm] = useState<PowerAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const running = entity.status === "running";
  const stopped = entity.status === "stopped";
  const pending = !!entity.pending;
  if (!running && !stopped && !pending) return null;

  async function run(a: PowerAction) {
    setBusy(true);
    setErr(null);
    const e = await onPower(a);
    setBusy(false);
    setConfirm(null);
    if (e) setErr(e);
  }
  const tip = !canAct ? "Acțiuni dezactivate pe acest server (mod doar citire) — vezi explicația din secțiunea Întreținere" : undefined;
  const btn = (a: PowerAction) => (
    <button key={a} className={`btn btn-sm ${POWER_LABEL[a].danger ? "btn-danger" : ""}`} disabled={!canAct || pending || busy} title={tip}
      onClick={() => (POWER_LABEL[a].confirm ? setConfirm(a) : void run(a))}>
      <Icon d={POWER_ICON[a]} size={13} /> {POWER_LABEL[a].label}
    </button>
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Control mașină">
      {pending ? (
        <span className="badge" style={{ "--c": "var(--info)" } as CSSProperties}>
          <span className="live-dot" style={{ "--c": "var(--info)" } as CSSProperties} /> {entity.pending!.label}
        </span>
      ) : stopped ? (
        entity.source === "agent" ? (
          <span className="text-fg3 text-[12.5px]">Mașina nu trimite date. Pornește-o din hipervizor (Proxmox etc.) sau fizic — agentul rulează în interiorul ei și nu o poate porni.</span>
        ) : (
          btn("start")
        )
      ) : (
        <>
          {btn("reboot")}
          {btn("shutdown")}
          {entity.source !== "agent" && btn("stop")}
        </>
      )}
      {err && <span role="alert" className="text-crittext w-full text-[12.5px]">{err}</span>}
      {confirm && (
        <ConfirmDialog title={`${POWER_LABEL[confirm].label}: ${entity.name}?`} confirmLabel={POWER_LABEL[confirm].label} danger={POWER_LABEL[confirm].danger} busy={busy} onConfirm={() => void run(confirm)} onCancel={() => !busy && setConfirm(null)}>
          <p className="m-0">{POWER_LABEL[confirm].confirm}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/* ───────────────────────── întreținere: comenzi în VM ───────────────────────── */

const RISK: Record<MaintenanceAction["risk"], { label: string; color: string }> = {
  safe: { label: "Sigur", color: "var(--ok)" },
  low: { label: "Risc mic", color: "var(--info)" },
  medium: { label: "Atenție", color: "var(--warn)" },
};

export function MaintenancePanel({
  entity, canAct, agentOk, agentInfo, onExec,
}: {
  entity: Pick<Entity, "name" | "status" | "kind" | "pending" | "source">;
  agentInfo?: AgentInfo | null;
  canAct: boolean;
  agentOk: boolean;
  onExec: (spec: { key?: string; command?: string }) => Promise<ExecOutcome>;
}) {
  const [confirm, setConfirm] = useState<{ title: string; command: string; spec: { key?: string; command?: string }; risk: MaintenanceAction["risk"]; custom: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ title: string; command: string; outcome: ExecOutcome } | null>(null);
  const [custom, setCustom] = useState("");

  const reason = !canAct
    ? 'Acțiunile sunt dezactivate pe acest server (mod „doar citire”). Ca să le activezi: creează în Proxmox un token cu rolul PVEVMAdmin și adaugă "allowActions": true serverului în PROXMOX_SERVERS (vezi Ghid).'
    : entity.kind !== "qemu"
      ? "Pentru containere (LXC) Proxmox nu permite rularea de comenzi prin API. Folosește Console din Proxmox sau pornește un shell în container."
      : entity.status !== "running"
        ? "Mașina trebuie să fie pornită."
        : !agentOk
          ? entity.source === "agent"
            ? "Agentul nu a raportat recent."
            : "Guest agent-ul nu răspunde în VM. Instalează/pornește qemu-guest-agent (vezi „Ce pot face?” la alerta de agent)."
          : null;
  const locked = reason != null || !!entity.pending;
  // pe mașinile cu agent, comenzile libere sunt permise doar dacă agentul e configurat așa (ALLOW_CUSTOM=1)
  const customOff = entity.source === "agent" && !!agentInfo && !agentInfo.customAllowed;

  async function run() {
    if (!confirm) return;
    setBusy(true);
    const outcome = await onExec(confirm.spec);
    setBusy(false);
    setResult({ title: outcome.ok ? outcome.title : confirm.title, command: confirm.command, outcome });
    setConfirm(null);
    if (confirm.custom && outcome.ok) setCustom("");
  }

  return (
    <section aria-label="Întreținere" className="flex flex-col gap-2">
      <div>
        <h3 className="m-0 text-[14px] font-semibold">Întreținere (comenzi în VM)</h3>
        <p className="text-fg3 m-0 text-[12.5px]">Se rulează în interiorul mașinii, {entity.source === "agent" ? "prin agentul pvmon" : "prin QEMU guest agent"}. Rezultatul apare aici și în jurnal. Pentru Linux.</p>
      </div>
      {reason && <p className="text-fg2 m-0 rounded-lg border border-dashed border-line px-3 py-2 text-[12.5px] leading-relaxed">{reason}</p>}

      <div className="grid gap-2.5 md:grid-cols-2" style={{ opacity: locked ? 0.6 : 1 }}>
        {MAINTENANCE.filter((m) => !m.hidden).map((m) => (
          <div key={m.key} className="card flex flex-col gap-2 p-3" style={{ boxShadow: "none" }}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-[13px] font-semibold">{m.title}</div>
              <span className="badge shrink-0" style={{ "--c": RISK[m.risk].color } as CSSProperties}>{m.frees ? RISK[m.risk].label : "Doar citire"}</span>
            </div>
            <p className="text-fg2 m-0 text-[12.5px] leading-snug">{m.description}</p>
            <details className="text-[12px]">
              <summary className="text-link cursor-pointer select-none">Arată comanda</summary>
              <code className="bg-surface2 border-line mt-1 block overflow-x-auto rounded border p-1.5 font-mono text-[11.5px] whitespace-pre-wrap">{m.command}</code>
            </details>
            <button className="btn btn-sm self-start" disabled={locked} onClick={() => setConfirm({ title: m.title, command: m.command, spec: { key: m.key }, risk: m.risk, custom: false })}>
              {m.frees ? "Rulează…" : "Arată raportul"}
            </button>
          </div>
        ))}
      </div>

      <details className="card p-3" style={{ boxShadow: "none", opacity: locked ? 0.6 : 1 }}>
        <summary className="cursor-pointer text-[13px] font-semibold select-none">Comandă personalizată (avansat)</summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-fg2 m-0 text-[12.5px] leading-snug">Rulează ca <b>root</b> în VM (<code>sh -c</code>). Nu poate fi anulată după pornire. Verifică atent comanda.</p>
          {customOff && <p className="text-crittext m-0 text-[12.5px] leading-snug">Comenzile personalizate sunt dezactivate pe această mașină. Ca să le permiți: pune <code>ALLOW_CUSTOM=1</code> în <code>/etc/pvmon-agent.conf</code> și rulează <code>systemctl restart pvmon-agent</code> (sau reinstalează cu <code>PVMON_ALLOW_CUSTOM=1</code>).</p>}
          <textarea className="input !h-24 w-full resize-y py-2 font-mono text-[12.5px]" maxLength={MAX_CUSTOM_COMMAND} placeholder="ex: systemctl restart nginx" value={custom} onChange={(e) => setCustom(e.target.value)} disabled={locked || customOff} aria-label="Comandă personalizată" spellCheck={false} />
          <div className="flex items-center gap-2">
            <button className="btn btn-sm" disabled={locked || customOff || !custom.trim()} onClick={() => setConfirm({ title: "Comandă personalizată", command: custom.trim(), spec: { command: custom.trim() }, risk: "medium", custom: true })}>
              Rulează…
            </button>
            <span className="text-fg3 num text-[12px]">{custom.length}/{MAX_CUSTOM_COMMAND}</span>
          </div>
        </div>
      </details>

      {confirm && (
        <ConfirmDialog title={`${confirm.title} pe ${entity.name}?`} confirmLabel="Rulează acum" danger={confirm.custom || confirm.risk === "medium"} busy={busy} onConfirm={() => void run()} onCancel={() => !busy && setConfirm(null)}>
          {confirm.custom && <p className="m-0 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2">Comanda rulează ca <b>root</b> și poate modifica sau șterge date. Nu poate fi anulată.</p>}
          {!confirm.custom && confirm.risk !== "safe" && <p className="m-0">Se șterg fișiere/cache din VM. Pașii sunt cei standard de curățare; nu se ating datele aplicațiilor.</p>}
          <div>
            <div className="text-fg3 mb-1 text-[12px]">Se va rula exact:</div>
            <pre className="bg-surface2 border-line m-0 overflow-x-auto rounded-lg border p-2.5 font-mono text-[12px] whitespace-pre-wrap">{confirm.command}</pre>
          </div>
        </ConfirmDialog>
      )}
      {result && <ResultDialog title={result.title} outcome={result.outcome} command={result.command} onClose={() => setResult(null)} />}
    </section>
  );
}
