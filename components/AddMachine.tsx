"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { fmtTime } from "@/lib/format";
import type { AgentRecord } from "@/lib/types";
import { ConfirmDialog } from "./Actions";
import { Ago, Empty, Icon, ICONS, Skeleton, useNow } from "./ui";
import { storage } from "./useMonitor";

const isLocal = (u: string) => /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);

/* ───────────────────────── dialog „Adaugă mașină” ───────────────────────── */

export function AddMachineDialog({ demo, onClose, onOpenMachine }: { demo: boolean; onClose: () => void; onOpenMachine: (entityId: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const now = useNow();
  const [name, setName] = useState("");
  const [url, setUrl] = useState(() => storage.get("pvmon.publicUrl") ?? (typeof location !== "undefined" ? location.origin : ""));
  const [custom, setCustom] = useState(false);
  const [insecure, setInsecure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: number; name: string } | null>(null);
  const [connected, setConnected] = useState<AgentRecord | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // după generarea codului, așteptăm prima conectare a agentului
  useEffect(() => {
    if (!code || connected) return;
    const t = setInterval(async () => {
      const r = await fetch("/api/agents", { cache: "no-store" }).catch(() => null);
      if (!r?.ok) return;
      const a = ((await r.json()) as { agents: AgentRecord[] }).agents.find((x) => x.name === code.name && x.status === "online");
      if (a) setConnected(a);
    }, 2000);
    return () => clearInterval(t);
  }, [code, connected]);

  const cleanUrl = url.trim().replace(/\/+$/, "");
  const urlOk = /^https?:\/\/([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(:\d{1,5})?$/.test(cleanUrl); // doar schema + gazdă + port (fără cale)
  const command = code ? `curl -fsSL "${cleanUrl}/api/agent/install?code=${code.code}" | sudo ${custom ? "PVMON_ALLOW_CUSTOM=1 " : ""}${insecure ? "PVMON_INSECURE=1 " : ""}bash` : "";

  async function generate() {
    setBusy(true);
    setErr(null);
    const r = await fetch("/api/agents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }) }).catch(() => null);
    setBusy(false);
    if (!r) return setErr("Nu mă pot conecta la server");
    const j = (await r.json().catch(() => null)) as { code?: string; expiresAt?: number; error?: string } | null;
    if (!r.ok || !j?.code) return setErr(j?.error ?? "Nu am putut genera codul");
    storage.set("pvmon.publicUrl", cleanUrl);
    setCode({ code: j.code, expiresAt: j.expiresAt ?? 0, name: name.trim() });
  }

  /** scriptul unic (agentul e inclus în el), cu adresa și codul deja înăuntru */
  async function fetchScript(): Promise<string | null> {
    if (!code) return null;
    const r = await fetch(`/api/agent/install?code=${code.code}&server=${encodeURIComponent(cleanUrl)}`, { cache: "no-store" }).catch(() => null);
    return r?.ok ? await r.text() : null;
  }
  async function downloadScript() {
    const t = await fetchScript();
    if (!t || !code) return setErr("Nu am putut genera scriptul.");
    const url = URL.createObjectURL(new Blob([t], { type: "text/x-shellscript" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `pvmon-install-${code.name.replace(/[^A-Za-z0-9._-]/g, "_")}.sh`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function copyScript() {
    const t = await fetchScript();
    if (!t) return setErr("Nu am putut genera scriptul.");
    try {
      await navigator.clipboard.writeText(t);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Clipboard indisponibil — folosește „Descarcă scriptul”.");
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard indisponibil */
    }
  }

  const left = code ? Math.max(0, Math.round((code.expiresAt - (now || code.expiresAt - 3_600_000)) / 1000)) : 0;
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} className="card m-auto w-[min(660px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="m-0 text-[16px] font-semibold">Adaugă o mașină</h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Închide"><Icon d={ICONS.close} size={14} /></button>
      </div>

      <div className="flex max-h-[72vh] flex-col gap-4 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed">
        {connected ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <span className="bg-ok grid size-12 place-items-center rounded-full text-white"><Icon d={ICONS.check} size={26} /></span>
            <h3 className="m-0 text-[16px]">„{connected.name}” este conectată</h3>
            <p className="text-fg2 m-0">{connected.os ?? "Linux"} · agent v{connected.version ?? "?"}. Datele apar în dashboard și poți controla mașina din detalii.</p>
            {demo && <p className="text-fg3 m-0 text-[12px]">Datele demo au fost scoase: de acum vezi doar mașinile tale.</p>}
            <div className="flex gap-2">
              <button className="btn btn-primary" onClick={() => { onOpenMachine(`agents:qemu:${connected.id}`); onClose(); }}>Deschide mașina</button>
              <button className="btn" onClick={onClose}>Închide</button>
            </div>
          </div>
        ) : !code ? (
          <>
            <p className="text-fg2 m-0">Mașina doar <b className="text-fg">trimite date</b> către dashboard (un agent mic, în bash) — nu deschide niciun port. Poți apoi s-o controlezi de aici: repornire, oprire, curățări, servicii.</p>
            <label className="flex flex-col gap-1.5 font-medium">
              Numele mașinii
              <input className="input !h-10" value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. web-01" maxLength={40} autoFocus />
            </label>
            <label className="flex flex-col gap-1.5 font-medium">
              Adresa dashboard-ului, așa cum o vede mașina
              <input className="input !h-10 font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.50:3000" spellCheck={false} />
              <span className="text-fg3 text-[12px] font-normal">Mașina trebuie să poată deschide această adresă (aceeași rețea, VPN sau HTTPS public).</span>
            </label>
            {urlOk && isLocal(cleanUrl) && (
              <p role="alert" className="m-0 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2">
                „localhost” nu funcționează din altă mașină. Folosește IP-ul sau numele acestui calculator în rețea (ex. <code>http://192.168.1.50:3000</code>) sau o adresă de VPN (Tailscale / WireGuard).
              </p>
            )}
            {urlOk && !isLocal(cleanUrl) && cleanUrl.startsWith("http://") && (
              <p className="m-0 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-[12.5px]">
                Adresă HTTP: datele și tokenul circulă necriptat. Comenzile sunt semnate (nu pot fi falsificate), dar datele pot fi citite în rețea. Pentru acces din afara rețelei de acasă folosește un VPN (Tailscale / WireGuard) sau HTTPS.
              </p>
            )}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <label className="flex cursor-pointer items-start gap-2"><input type="checkbox" className="mt-1" checked={custom} onChange={(e) => setCustom(e.target.checked)} /> <span><b>Permite comenzi personalizate</b> (rulate ca root). Implicit agentul rulează doar acțiunile fixe din catalog (curățări, diagnostic, repornire servicii).</span></label>
              <label className="flex cursor-pointer items-start gap-2"><input type="checkbox" className="mt-1" checked={insecure} onChange={(e) => setInsecure(e.target.checked)} /> <span>Certificat HTTPS self-signed (nu verifica certificatul dashboard-ului).</span></label>
            </fieldset>
            {err && <p role="alert" className="m-0 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2">{err}</p>}
            {demo && <p className="text-fg3 m-0 text-[12px]">Când prima mașină se conectează, datele demo dispar.</p>}
          </>
        ) : (
          <>
            <div>
              <h3 className="m-0 mb-1 text-[14px]">Rulează pe mașina „{code.name}” (Linux, ca root):</h3>
              <div className="flex items-start gap-2">
                <pre className="bg-surface2 border-line m-0 min-w-0 flex-1 overflow-x-auto rounded-lg border p-3 font-mono text-[12px] whitespace-pre-wrap break-all">{command}</pre>
                <button className="btn btn-sm shrink-0" onClick={() => void copy()}>{copied ? "Copiat ✓" : "Copiază"}</button>
              </div>
              <p className="text-fg3 m-0 mt-1.5 text-[12px]">Un singur script face tot: instalează agentul, îl înregistrează, pornește serviciul <code>pvmon-agent</code> și pregătește mașina (jurnal limitat, curățare săptămânală). Codul e de unică folosință și expiră în <b className="num">{Math.ceil(left / 60)} min</b>.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-fg2 text-[12.5px]">Sau ca <b>un singur fișier</b> pe mașină (<code>sudo bash fișier.sh</code>):</span>
                <button className="btn btn-sm" onClick={() => void downloadScript()}><Icon d={ICONS.download} size={13} /> Descarcă scriptul</button>
                <button className="btn btn-sm" onClick={() => void copyScript()}>Copiază scriptul întreg</button>
              </div>
              {err && <p role="alert" className="text-crittext m-0 mt-1 text-[12.5px]">{err}</p>}
            </div>
            <div className="bg-surface2 border-line flex items-center gap-3 rounded-lg border px-3 py-2.5">
              <span className="live-dot" style={{ "--c": "var(--info)" } as CSSProperties} />
              <span className="text-fg2">{left > 0 ? "Aștept prima conectare a mașinii…" : "Codul a expirat. Generează altul."}</span>
            </div>
            <details className="text-[12.5px]">
              <summary className="text-link cursor-pointer select-none">Cum verific pe mașină?</summary>
              <p className="m-0 mt-1.5">Verificare: <code>/usr/local/lib/pvmon-agent.sh --check</code> · Jurnal: <code>journalctl -u pvmon-agent -f</code> · Dacă nu apare, vezi că mașina ajunge la <code>{cleanUrl}</code> (<code>curl -I {cleanUrl}/login</code>).</p>
            </details>
          </>
        )}
      </div>

      {!connected && (
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button className="btn" onClick={onClose}>{code ? "Închide (instalarea continuă)" : "Anulează"}</button>
          {!code ? <button className="btn btn-primary" onClick={() => void generate()} disabled={busy || !name.trim() || !urlOk}>{busy ? "Se generează…" : "Generează comanda"}</button> : left <= 0 && <button className="btn btn-primary" onClick={() => setCode(null)}>Generează alt cod</button>}
        </div>
      )}
    </dialog>
  );
}

/* ───────────────────────── lista de mașini cu agent ───────────────────────── */

const STATUS: Record<AgentRecord["status"], { label: string; color: string }> = {
  online: { label: "Online", color: "var(--ok)" },
  offline: { label: "Nu trimite date", color: "var(--crit)" },
  pending: { label: "Așteaptă prima conectare", color: "var(--info)" },
};

export function AgentsPanel({ list, onAdd, onOpen, onDelete }: { list: AgentRecord[] | null; onAdd: () => void; onOpen: (entityId: string) => void; onDelete: (id: number) => Promise<void> }) {
  const [del, setDel] = useState<AgentRecord | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section aria-label="Mașini cu agent" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="m-0 mr-auto text-[15px] font-semibold">Mașini cu agent <span className="text-fg3 num font-normal">· {list?.length ?? "…"}</span></h2>
        <button className="btn btn-sm btn-primary" onClick={onAdd}>+ Adaugă mașină</button>
      </div>
      <div className="card overflow-x-auto">
        {list === null ? (
          <div className="p-4"><Skeleton className="h-10" /></div>
        ) : list.length === 0 ? (
          <Empty>Nicio mașină cu agent încă. Apasă „Adaugă mașină”, rulezi o linie pe mașină și apare aici.</Empty>
        ) : (
          <table className="w-full min-w-[620px] border-collapse text-[13px]">
            <thead><tr className="text-fg3 border-line border-b text-left text-[11.5px] uppercase"><th className="px-3 py-2.5 font-medium">Nume</th><th className="py-2.5 font-medium">Stare</th><th className="py-2.5 font-medium">Ultimul raport</th><th className="py-2.5 font-medium">Sistem</th><th className="px-3 py-2.5 text-right font-medium">Acțiuni</th></tr></thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id} className="border-line border-b last:border-b-0">
                  <td className="px-3 py-2 font-semibold">{a.name}{a.hostname && a.hostname !== a.name && <span className="text-fg3 font-normal"> · {a.hostname}</span>}</td>
                  <td className="py-2"><span className="badge" style={{ "--c": STATUS[a.status].color } as CSSProperties}>{STATUS[a.status].label}</span></td>
                  <td className="num text-fg2 py-2" title={a.lastSeen ? fmtTime(a.lastSeen) : undefined}>{a.lastSeen ? <Ago ts={a.lastSeen} /> : "—"}</td>
                  <td className="text-fg2 py-2">{a.os ?? "—"}{a.version && <span className="text-fg3"> · agent v{a.version}</span>}</td>
                  <td className="px-3 py-2 text-right">
                    <span className="inline-flex gap-1.5">
                      {a.status !== "pending" && <button className="btn btn-sm" onClick={() => onOpen(`agents:qemu:${a.id}`)}>Deschide</button>}
                      <button className="btn btn-sm btn-danger" onClick={() => setDel(a)} aria-label={`Șterge ${a.name}`}><Icon d={ICONS.trash} size={13} /></button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {del && (
        <ConfirmDialog title={`Elimini „${del.name}”?`} confirmLabel="Elimină" danger busy={busy} onCancel={() => !busy && setDel(null)} onConfirm={async () => { setBusy(true); await onDelete(del.id); setBusy(false); setDel(null); }}>
          <p className="m-0">Mașina dispare din dashboard, iar tokenul ei încetează să funcționeze (agentul primește „neautorizat”). Pe mașină rămâne instalat agentul — oprește-l cu <code>systemctl disable --now pvmon-agent</code> dacă nu mai vrei să ruleze.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
