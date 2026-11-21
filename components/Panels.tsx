"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { fmtBytes, fmtDuration, fmtTime } from "@/lib/format";
import { hintFor } from "@/lib/hints";
import { DEFAULT_SETTINGS, SEV_RANK, type ActiveAlert, type EntitySummary, type Incident, type ServerStatus, type Settings, type Thresholds } from "@/lib/types";
import { download } from "./LogPanel";
import { Ago, Bar, Empty, Icon, ICONS, SEV_COLOR, SevBadge, Skeleton, StatusPill } from "./ui";

/* ───────────────────────── Incidente salvate ───────────────────────── */

type IncFilter = "all" | "active" | "resolved" | "unacked";
const PAGE = 100;

const IncidentRow = memo(function IncidentRow({ i, onAct, onOpen }: { i: Incident; onAct: (a: string, id: string) => void; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const active = i.resolvedAt == null;
  return (
    <li className="border-line cv-auto border-b px-3.5 py-3 last:border-b-0" style={{ borderLeft: `3px solid ${active ? SEV_COLOR[i.severity] : "var(--axis)"}`, opacity: i.acknowledged ? 0.92 : 1 }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <SevBadge sev={i.severity} />
        <button className="row-btn cursor-pointer font-semibold hover:underline" onClick={() => onOpen(i.entityId)}>
          {i.entityName}
        </button>
        <span className="badge" style={{ "--c": active ? "var(--crit)" : "var(--ok)" } as React.CSSProperties}>
          {active ? "Activ" : "Rezolvat"}
        </span>
        {i.source === "manual" && <span className="badge">salvat manual</span>}
        {i.acknowledged && <span className="badge">recunoscut</span>}
        <span className="ml-auto flex gap-1.5">
          <button className="btn btn-sm" onClick={() => onAct(i.acknowledged ? "unack" : "ack", i.id)}>
            {i.acknowledged ? "Anulează recunoașterea" : "Recunoaște"}
          </button>
          <button className="btn btn-sm btn-danger" onClick={() => onAct("delete", i.id)} aria-label="Șterge incidentul">
            <Icon d={ICONS.trash} size={13} />
          </button>
        </span>
      </div>
      <p className="m-0 mt-1.5 text-[13px]">{i.message}</p>
      {i.detail && (
        <>
          <button className="text-link mt-1 cursor-pointer text-[12px] hover:underline" onClick={() => setOpen((o) => !o)}>
            {open ? "ascunde detalii" : "detalii eroare"}
          </button>
          {open && <pre className="bg-surface2 border-line mt-1.5 overflow-x-auto rounded-lg border p-2.5 font-mono text-[11.5px] whitespace-pre-wrap">{i.detail}</pre>}
        </>
      )}
      <dl className="text-fg3 num m-0 mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
        <div><dt className="inline">Prima apariție: </dt><dd className="text-fg2 inline">{fmtTime(i.firstSeen)}</dd></div>
        <div><dt className="inline">Ultima eroare: </dt><dd className="text-fg2 inline">{fmtTime(i.lastSeen)} (<Ago ts={i.lastSeen} />)</dd></div>
        <div><dt className="inline">Apariții: </dt><dd className="text-fg2 inline">{i.occurrences}</dd></div>
        {i.resolvedAt && <div><dt className="inline">Rezolvat: </dt><dd className="text-fg2 inline">{fmtTime(i.resolvedAt)}</dd></div>}
      </dl>
    </li>
  );
});

export function IncidentsPanel({
  list, onAct, onOpen,
}: {
  list: Incident[] | null;
  onAct: (action: string, id?: string) => void;
  onOpen: (entityId: string) => void;
}) {
  const [f, setF] = useState<IncFilter>("all");
  const [limit, setLimit] = useState(PAGE);
  const [confirm, setConfirm] = useState(false);
  const rows = useMemo(() => {
    const l = list ?? [];
    return l.filter((i) => (f === "all" ? true : f === "active" ? i.resolvedAt == null : f === "resolved" ? i.resolvedAt != null : !i.acknowledged));
  }, [list, f]);
  const resolvedCount = list?.filter((i) => i.resolvedAt != null).length ?? 0;

  const csv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const head = "severitate,resursa,regula,mesaj,prima aparitie,ultima eroare,aparitii,rezolvat,recunoscut";
    const body = (list ?? []).map((i) => [i.severity, esc(i.entityName), esc(i.rule), esc(i.message), new Date(i.firstSeen).toISOString(), new Date(i.lastSeen).toISOString(), i.occurrences, i.resolvedAt ? new Date(i.resolvedAt).toISOString() : "", i.acknowledged].join(","));
    download("incidente.csv", [head, ...body].join("\n"), "text/csv");
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="m-0 text-[15px] font-semibold">Incidente salvate</h2>
          <p className="text-fg3 m-0 text-[12.5px]">Erorile și alertele critice se salvează automat și rămân chiar dacă ștergi jurnalul.</p>
        </div>
        {(["all", "active", "resolved", "unacked"] as IncFilter[]).map((k) => (
          <button key={k} className="chip" aria-pressed={f === k} onClick={() => setF(k)}>
            {{ all: "Toate", active: "Active", resolved: "Rezolvate", unacked: "Nerecunoscute" }[k]}
          </button>
        ))}
        <button className="btn btn-sm" onClick={() => download("incidente.json", JSON.stringify(list ?? [], null, 2))} disabled={!list?.length}><Icon d={ICONS.download} size={13} /> JSON</button>
        <button className="btn btn-sm" onClick={csv} disabled={!list?.length}><Icon d={ICONS.download} size={13} /> CSV</button>
        <button
          className={`btn btn-sm ${confirm ? "btn-primary !bg-crit" : "btn-danger"}`}
          disabled={!resolvedCount}
          onClick={() => {
            if (!confirm) {
              setConfirm(true);
              setTimeout(() => setConfirm(false), 4000);
            } else {
              setConfirm(false);
              onAct("clearResolved");
            }
          }}
        >
          <Icon d={ICONS.trash} size={13} /> {confirm ? `Confirmă (${resolvedCount})` : "Șterge rezolvate"}
        </button>
      </div>
      <div className="card overflow-hidden">
        {list === null ? (
          <div className="flex flex-col gap-3 p-4">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
        ) : rows.length === 0 ? (
          <Empty>{list.length ? "Niciun incident pentru filtrul ales." : "Nu există incidente salvate."}</Empty>
        ) : (
          <ul className="m-0 list-none p-0">
            {rows.slice(0, limit).map((i) => <IncidentRow key={i.id} i={i} onAct={onAct} onOpen={onOpen} />)}
            {rows.length > limit && (
              <li className="p-3 text-center"><button className="btn btn-sm" onClick={() => setLimit((l) => l + PAGE)}>Arată mai multe ({rows.length - limit})</button></li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Infrastructură: servere, noduri, storage ───────────────────────── */

export function InfraPanel({
  servers, entities, settings, onOpen,
}: {
  servers: ServerStatus[];
  entities: EntitySummary[];
  settings: Settings;
  onOpen: (id: string) => void;
}) {
  const realServers = servers.filter((x) => x.kind !== "agent");
  const nodes = entities.filter((e) => e.kind === "node");
  const storages = entities.filter((e) => e.kind === "storage");
  return (
    <div className="flex flex-col gap-5">
      {realServers.length > 0 && (
      <section>
        <h2 className="m-0 mb-2 text-[15px] font-semibold">Servere Proxmox</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {realServers.map((s) => {
            const ent = entities.find((e) => e.id === `${s.id}:server`);
            return (
              <button key={s.id} className="card row-btn cursor-pointer p-3.5 text-left" onClick={() => ent && onOpen(ent.id)} style={{ borderLeft: `3px solid ${s.ok ? "var(--ok)" : "var(--crit)"}` }}>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{s.name}</span>
                  <StatusPill status={s.ok ? "online" : "offline"} />
                  <span className="badge" title={s.actions ? "Poți porni/opri mașini și rula comenzi" : "Doar citire: pentru acțiuni adaugă allowActions și un token PVEVMAdmin"}>{s.actions ? "acțiuni activate" : "doar citire"}</span>
                  <span className="text-fg3 ml-auto truncate text-[12px]">{s.url}</span>
                </div>
                <dl className="text-fg3 num m-0 mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
                  <div><dt className="inline">Ultima citire reușită: </dt><dd className="text-fg2 inline"><Ago ts={s.lastOk} /></dd></div>
                  <div><dt className="inline">Latență: </dt><dd className="text-fg2 inline">{s.latencyMs != null ? `${s.latencyMs} ms` : "—"}</dd></div>
                  <div><dt className="inline">Noduri: </dt><dd className="text-fg2 inline">{s.nodes}</dd></div>
                  <div><dt className="inline">Mașini: </dt><dd className="text-fg2 inline">{s.guests}</dd></div>
                </dl>
                {s.lastError && <p className="text-crittext m-0 mt-1.5 text-[12.5px] break-words">{s.lastError}</p>}
              </button>
            );
          })}
        </div>
      </section>
      )}

      {nodes.length > 0 && (
      <section>
        <h2 className="m-0 mb-2 text-[15px] font-semibold">Noduri</h2>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {nodes.map((n) => (
            <button key={n.id} className="card row-btn cursor-pointer p-3.5 text-left" onClick={() => onOpen(n.id)} style={n.severity ? { borderLeft: `3px solid ${SEV_COLOR[n.severity]}` } : undefined}>
              <div className="flex items-center gap-2">
                <span className="font-semibold">{n.name}</span>
                <StatusPill status={n.status} />
                <span className="text-fg3 ml-auto text-[12px]">{n.serverName}</span>
              </div>
              <div className="mt-2.5 flex flex-col gap-2">
                <Meter label="CPU" pct={n.cpu} t={settings.cpu} />
                <Meter label="RAM" pct={n.memPct} t={settings.mem} extra={n.memTotal ? `${fmtBytes(n.memUsed)} / ${fmtBytes(n.memTotal)}` : undefined} />
                <Meter label="Disc" pct={n.diskPct} t={settings.disk} extra={n.diskTotal ? `${fmtBytes(n.diskUsed)} / ${fmtBytes(n.diskTotal)}` : undefined} />
              </div>
              <div className="text-fg3 num mt-2 text-[12px]">Uptime {fmtDuration(n.uptime)} · citit <Ago ts={n.lastRead} /></div>
            </button>
          ))}
        </div>
      </section>
      )}

      {storages.length > 0 && (
        <section>
          <h2 className="m-0 mb-2 text-[15px] font-semibold">Storage</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {storages.map((n) => (
              <button key={n.id} className="card row-btn cursor-pointer p-3.5 text-left" onClick={() => onOpen(n.id)} style={n.severity ? { borderLeft: `3px solid ${SEV_COLOR[n.severity]}` } : undefined}>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{n.name}</span>
                  <span className="text-fg3 text-[12px]">{n.node}</span>
                  {n.activeAlerts > 0 && n.severity && <span className="ml-auto"><SevBadge sev={n.severity} /></span>}
                </div>
                <div className="mt-2.5"><Meter label="Spațiu" pct={n.diskPct} t={settings.disk} ticks extra={n.diskTotal ? `${fmtBytes(n.diskUsed)} / ${fmtBytes(n.diskTotal)}` : undefined} /></div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export function Meter({ label, pct, t, extra, ticks }: { label: string; pct: number | null; t: Thresholds; extra?: string; ticks?: boolean }) {
  return (
    <div>
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-fg2">{label}</span>
        <span className="num"><span className="font-semibold">{pct == null ? "—" : `${pct.toFixed(pct >= 99.5 || pct < 10 ? 1 : 0)}%`}</span>{extra && <span className="text-fg3"> · {extra}</span>}</span>
      </div>
      <div className="mt-1"><Bar pct={pct} t={t} ticks={ticks} label={label} /></div>
    </div>
  );
}

/* ───────────────────────── Setări praguri ───────────────────────── */

export function SettingsModal({ settings, onSave, onClose, onAccount }: { settings: Settings; onSave: (s: Settings) => Promise<string | null>; onClose: () => void; onAccount?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Settings>(() => structuredClone(settings));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const set = (g: "disk" | "mem" | "cpu", k: keyof Thresholds, v: number) => setDraft((d) => ({ ...d, [g]: { ...d[g], [k]: v } }));

  async function save() {
    for (const g of ["disk", "mem", "cpu"] as const) {
      const t = draft[g];
      if (!(t.warning > 0 && t.warning < t.error && t.error < t.critical && t.critical <= 100)) return setErr("Pragurile trebuie să fie crescătoare (avertizare < eroare < critic) și maximum 100%.");
    }
    setBusy(true);
    const e = await onSave(draft);
    setBusy(false);
    if (e) setErr(e);
    else onClose();
  }

  const groups: Array<["disk" | "mem" | "cpu", string, string]> = [
    ["disk", "Disc", "Se aplică pe fiecare partiție din VM (prin guest agent), containere, noduri și storage."],
    ["mem", "RAM", "Memorie folosită din cea alocată."],
    ["cpu", "CPU", "Se declanșează doar dacă depășirea ține mai multe citiri la rând (evită alarme false la vârfuri scurte)."],
  ];

  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} className="card m-auto w-[min(560px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="m-0 text-[16px] font-semibold">Setări</h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Închide"><Icon d={ICONS.close} size={14} /></button>
      </div>
      <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto px-5 py-4">
        {onAccount && (
          <section aria-labelledby="set-account" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-3.5 py-3">
            <div className="min-w-0">
              <h3 id="set-account" className="m-0 text-[14px] font-semibold">Cont și securitate</h3>
              <p className="text-fg3 m-0 mt-0.5 text-[12.5px]">Schimbă parola și gestionează autentificarea în doi pași (2FA).</p>
            </div>
            <button className="btn btn-primary" onClick={onAccount}>Schimbă parola / 2FA</button>
          </section>
        )}
        <h3 className="m-0 text-[14px] font-semibold">Praguri de alertare</h3>
        {groups.map(([g, label, hint]) => (
          <fieldset key={g} className="m-0 border-0 p-0">
            <legend className="mb-0.5 p-0 font-semibold">{label}</legend>
            <p className="text-fg3 m-0 mb-2 text-[12.5px]">{hint}</p>
            <div className="grid grid-cols-3 gap-2.5">
              {(["warning", "error", "critical"] as const).map((k) => (
                <label key={k} className="flex flex-col gap-1 text-[12px]">
                  <span className="flex items-center gap-1.5 text-fg2">
                    <span className="inline-block size-2 rounded-full" style={{ background: SEV_COLOR[k] }} />
                    {{ warning: "Avertizare", error: "Eroare", critical: "Critic" }[k]} (%)
                  </span>
                  <input className="input num" type="number" min={1} max={100} step={1} value={draft[g][k]} onChange={(e) => set(g, k, Number(e.target.value))} />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <div className="grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="text-fg2">Citiri consecutive CPU înainte de alertă</span>
            <input className="input num" type="number" min={1} max={20} value={draft.cpuSustain} onChange={(e) => setDraft((d) => ({ ...d, cpuSustain: Number(e.target.value) }))} />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="text-fg2">Histerezis (puncte % sub prag)</span>
            <input className="input num" type="number" min={0} max={10} step={0.5} value={draft.hysteresis} onChange={(e) => setDraft((d) => ({ ...d, hysteresis: Number(e.target.value) }))} />
          </label>
        </div>
        <p className="text-fg3 m-0 text-[12px]">Notificări externe (Telegram / webhook) se configurează din <code>.env.local</code>: <code>TELEGRAM_BOT_TOKEN</code>, <code>TELEGRAM_CHAT_ID</code>, <code>ALERT_WEBHOOK_URL</code>.</p>
        {err && <p role="alert" className="m-0 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-[13px]">{err}</p>}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
        <button className="btn btn-sm" onClick={() => setDraft(structuredClone(DEFAULT_SETTINGS))}>Valori implicite</button>
        <span className="flex gap-2">
          <button className="btn" onClick={onClose}>Anulează</button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? "Se salvează…" : "Salvează"}</button>
        </span>
      </div>
    </dialog>
  );
}

export const worstRank = (alerts: ActiveAlert[]) => alerts.reduce((m, a) => Math.max(m, a.acknowledged ? -1 : SEV_RANK[a.severity]), -1);

/** „Ce pot face?” — îndrumare simplă sub fiecare alertă. */
export function Hint({ rule }: { rule: string }) {
  const h = hintFor(rule);
  if (!h) return null;
  return (
    <details className="text-fg2 w-full text-[12.5px]">
      <summary className="text-link cursor-pointer select-none">Ce pot face?</summary>
      <p className="m-0 mt-1 max-w-[70ch] leading-relaxed">{h}</p>
    </details>
  );
}

/* ───────────────────────── Ghid: conectare Proxmox + legendă ───────────────────────── */

const EXAMPLE = `PROXMOX_SERVERS='[{"name":"pve1","url":"https://192.168.1.10:8006","tokenId":"monitor@pve!dash","tokenSecret":"XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX","insecureTls":true}]'`;

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="bg-[var(--btn)] grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-semibold text-white">{n}</span>
      <div className="min-w-0 text-[13px]">
        <b>{title}</b>
        <div className="text-fg2 mt-0.5 leading-relaxed">{children}</div>
      </div>
    </li>
  );
}

export function HelpDialog({ demo, onClose }: { demo: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(EXAMPLE);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard indisponibil */
    }
  };
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} className="card m-auto w-[min(620px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="m-0 text-[16px] font-semibold">Ghid rapid</h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Închide"><Icon d={ICONS.close} size={14} /></button>
      </div>
      <div className="flex max-h-[72vh] flex-col gap-5 overflow-y-auto px-5 py-4">
        {demo && <p className="m-0 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-[13px]">Acum vezi <b>date demo</b> (simulate). Urmează pașii de mai jos ca să vezi serverele tale reale.</p>}
        <section>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Cel mai simplu: adaugă o mașină cu agent</h3>
          <p className="text-fg2 m-0 mb-2 text-[13px] leading-relaxed">
            Apasă <b>Adaugă mașină</b>, dai un nume și copiezi linia generată pe mașină (Linux, ca root). Un agent mic <b>trimite datele</b> către dashboard (nu deschide niciun port) și poți apoi controla mașina de aici: repornire, oprire, curățări, servicii. Nu ai nevoie de Proxmox. Dashboard-ul trebuie să fie accesibil din mașină — aceeași rețea sau un VPN (Tailscale / WireGuard) / HTTPS.
          </p>
        </section>
        <section>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Conectează Proxmox în 3 pași</h3>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            <Step n={1} title="Creează un token API în Proxmox">
              Datacenter → Permissions → API Tokens → Add. Alege un utilizator, numește token-ul (ex. <code>dash</code>) și bifează <i>Privilege Separation</i>. Apoi la Permissions adaugă rolul <code>PVEAuditor</code> pe calea <code>/</code> pentru token. Copiază <i>Secret</i>-ul (se arată o singură dată). Mai simplu: pe serverul Proxmox rulează <code>bash scripts/proxmox/setup-token.sh</code> — creează totul și îți dă linia gata de lipit.
            </Step>
            <Step n={2} title="Adaugă serverul în .env.local">
              <div className="mt-1 flex items-start gap-2">
                <pre className="bg-surface2 border-line m-0 min-w-0 flex-1 overflow-x-auto rounded-lg border p-2.5 font-mono text-[11.5px] whitespace-pre-wrap">{EXAMPLE}</pre>
                <button className="btn btn-sm shrink-0" onClick={copy}>{copied ? "Copiat ✓" : "Copiază"}</button>
              </div>
              <span className="text-fg3 mt-1 block text-[12px]">Poți pune mai multe servere în listă. Pentru certificat valid pune <code>{'"insecureTls": false'}</code>.</span>
            </Step>
            <Step n={3} title="Repornește aplicația">
              Oprește și pornește din nou <code>npm run dev</code> (sau <code>npm start</code>). Modul DEMO dispare singur.
            </Step>
          </ol>
        </section>
        <section>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Unde văd și rezolv problemele?</h3>
          <p className="text-fg2 m-0 mb-4 text-[13px] leading-relaxed">
            În tabul <b>Probleme</b>: sus vezi ce a căzut, ce e oprit și ce a pornit recent; dedesubt, fiecare problemă se deschide și îți spune <b>ce se întâmplă, de ce contează, ce a cauzat-o și cum o rezolvi pas cu pas</b>, cu butoane „Aplică” pentru soluțiile care se pot face direct (pornire, diagnostic, curățare).
          </p>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Pornire, oprire și comenzi</h3>
          <p className="text-fg2 m-0 mb-4 text-[13px] leading-relaxed">
            Implicit aplicația doar <b>citește</b>. Ca să poți porni/opri mașini și rula curățări în VM: creează un token cu rolul <code>PVEVMAdmin</code> și adaugă <code>{'"allowActions": true'}</code> serverului în <code>PROXMOX_SERVERS</code>. Comenzile din VM cer QEMU guest agent (doar mașini virtuale, nu LXC).
          </p>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Cum citești nivelurile</h3>
          <ul className="text-fg2 m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
            <li><b className="text-fg">Avertizare</b> — atenție, nu e urgent (ex. disc peste 75%).</li>
            <li><b className="text-fg">Eroare</b> — ar trebui să acționezi curând (ex. disc peste 85%). Se salvează în Incidente.</li>
            <li><b className="text-fg">Critic</b> — acționează acum (mașină căzută, disc peste 95%, server inaccesibil). Se salvează în Incidente.</li>
            <li><b className="text-fg">Recunoaște</b> — spui „am văzut”; alerta rămâne vizibilă dar nu mai sună și nu mai numără ca nouă.</li>
            <li><b className="text-fg">Șterge jurnalul</b> — golește doar lista de evenimente; alertele active și Incidentele salvate rămân.</li>
          </ul>
        </section>
        <section>
          <h3 className="m-0 mb-2 text-[14px] font-semibold">Scurtături</h3>
          <p className="text-fg2 m-0 text-[13px]"><kbd className="rounded border border-line px-1.5">/</kbd> caută o mașină · <kbd className="rounded border border-line px-1.5">Esc</kbd> închide detaliile.</p>
        </section>
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3"><button className="btn btn-primary" onClick={onClose}>Am înțeles</button></div>
    </dialog>
  );
}
