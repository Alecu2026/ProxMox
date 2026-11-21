"use client";

import { useEffect, useRef, useState } from "react";
import type { AccountStatus } from "@/lib/accounts-types";
import { Icon, ICONS } from "./ui";

interface Resp {
  error?: string;
  ok?: boolean;
  secret?: string;
  qr?: string;
  recoveryCodes?: string[];
  retryAfter?: number;
}

async function post(url: string, body: unknown): Promise<{ ok: boolean; j: Resp | null }> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) return { ok: false, j: { error: "Nu mă pot conecta la server" } };
  return { ok: r.ok, j: (await r.json().catch(() => null)) as Resp | null };
}

type Step = "idle" | "setup" | "codes" | "regen" | "disable";

export function SecurityDialog({ account, onChanged, onClose }: { account: AccountStatus | null; onChanged: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>("idle");
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // schimbare parolă
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [pwCode, setPwCode] = useState("");

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const reset = () => { setCode(""); setPassword(""); setErr(null); };

  async function startSetup() {
    setBusy(true); setErr(null); setMsg(null);
    const r = await post("/api/account/2fa", { action: "setup" });
    setBusy(false);
    if (!r.ok || !r.j?.secret || !r.j.qr) return setErr(r.j?.error ?? "Nu am putut porni configurarea.");
    setSetup({ secret: r.j.secret, qr: r.j.qr });
    setStep("setup");
    reset();
  }
  async function enable() {
    setBusy(true); setErr(null);
    const r = await post("/api/account/2fa", { action: "enable", code });
    setBusy(false);
    if (!r.ok || !r.j?.recoveryCodes) return setErr(r.j?.error ?? "Cod incorect.");
    setCodes(r.j.recoveryCodes); setSaved(false); setSetup(null); setStep("codes"); reset(); onChanged();
  }
  async function regen() {
    setBusy(true); setErr(null);
    const r = await post("/api/account/2fa", { action: "regen", code });
    setBusy(false);
    if (!r.ok || !r.j?.recoveryCodes) return setErr(r.j?.error ?? "Cod incorect.");
    setCodes(r.j.recoveryCodes); setSaved(false); setStep("codes"); reset(); onChanged();
  }
  async function disable() {
    setBusy(true); setErr(null);
    const r = await post("/api/account/2fa", { action: "disable", password, code });
    setBusy(false);
    if (!r.ok) return setErr(r.j?.error ?? "Nu am putut dezactiva 2FA.");
    setStep("idle"); reset(); setMsg("2FA a fost dezactivat. Celelalte sesiuni au fost deconectate."); onChanged();
  }
  async function changePw() {
    setBusy(true); setErr(null); setMsg(null);
    const r = await post("/api/account/password", { current: cur, next, code: pwCode });
    setBusy(false);
    if (!r.ok) return setErr(r.j?.error ?? "Nu am putut schimba parola.");
    setCur(""); setNext(""); setPwCode(""); setMsg("Parola a fost schimbată. Celelalte sesiuni au fost deconectate.");
  }
  async function copyCodes() {
    try { await navigator.clipboard.writeText(codes.join("\n")); } catch { /* clipboard indisponibil */ }
  }

  const enabled = !!account?.totpEnabled;
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && step !== "codes" && onClose()} className="card m-auto w-[min(620px,calc(100vw-24px))] p-0 backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="m-0 text-[16px] font-semibold">Securitate cont</h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Închide" disabled={step === "codes" && !saved}><Icon d={ICONS.close} size={14} /></button>
      </div>

      <div className="flex max-h-[74vh] flex-col gap-5 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed">
        <p className="text-fg2 m-0">Autentificat ca <b className="text-fg">{account?.email ?? "…"}</b></p>
        {msg && <p role="status" className="m-0 rounded-lg border border-ok/50 bg-ok/10 px-3 py-2">{msg}</p>}

        {/* ───────── 2FA ───────── */}
        <section className="flex flex-col gap-3" aria-label="Autentificare în doi pași">
          <div className="flex items-center gap-2">
            <h3 className="m-0 text-[14px] font-semibold">Autentificare în doi pași (2FA)</h3>
            <span className="badge" style={{ "--c": enabled ? "var(--ok)" : "var(--warn)" } as React.CSSProperties}>{enabled ? "Activată" : "Dezactivată"}</span>
          </div>

          {account && !account.persistent && <p className="text-fg2 m-0">2FA are nevoie de baza de date (<code>DATABASE_URL</code>) ca să se păstreze.</p>}

          {step === "idle" && !enabled && account?.persistent && (
            <>
              <p className="text-fg2 m-0">După parolă, ți se cere și un cod de 6 cifre dintr-o aplicație de pe telefon (Google Authenticator, Authy, 1Password, Microsoft Authenticator). Chiar dacă cineva îți află parola, nu poate intra fără telefon.</p>
              <button className="btn btn-primary self-start" onClick={() => void startSetup()} disabled={busy}>Activează 2FA</button>
            </>
          )}

          {step === "setup" && setup && (
            <div className="flex flex-col gap-3">
              <ol className="text-fg2 m-0 list-decimal pl-5">
                <li>Deschide aplicația de autentificare și alege „Adaugă cont” / „Scanează cod QR”.</li>
                <li>Scanează codul de mai jos (sau introdu manual cheia).</li>
                <li>Scrie codul de 6 cifre afișat de aplicație și apasă „Confirmă”.</li>
              </ol>
              <div className="flex flex-wrap items-center gap-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={setup.qr} alt="Cod QR pentru aplicația de autentificare" width={176} height={176} className="rounded-lg border border-line bg-white p-1" />
                <div className="min-w-0 flex-1">
                  <div className="text-fg3 mb-1 text-[12px]">Cheie pentru introducere manuală</div>
                  <code className="bg-surface2 border-line block rounded-lg border p-2 text-[13px] break-all select-all">{setup.secret}</code>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input className="input num !h-10 w-[140px] tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Cod de verificare" />
                <button className="btn btn-primary" onClick={() => void enable()} disabled={busy || !code.trim()}>{busy ? "Se verifică…" : "Confirmă"}</button>
                <button className="btn" onClick={() => { setStep("idle"); setSetup(null); reset(); }}>Anulează</button>
              </div>
            </div>
          )}

          {step === "codes" && (
            <div className="flex flex-col gap-3 rounded-lg border border-warn/50 bg-warn/10 p-3">
              <p className="m-0"><b>Salvează codurile de recuperare.</b> Fiecare merge o singură dată, dacă pierzi telefonul. Nu le vei mai putea vedea după ce închizi fereastra.</p>
              <ul className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 font-mono text-[14px] sm:grid-cols-5">
                {codes.map((c) => <li key={c} className="bg-surface border-line rounded-md border px-2 py-1 text-center select-all">{c}</li>)}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <button className="btn btn-sm" onClick={() => void copyCodes()}>Copiază codurile</button>
                <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> Le-am salvat într-un loc sigur</label>
                <button className="btn btn-primary ml-auto" disabled={!saved} onClick={() => { setStep("idle"); setCodes([]); setMsg("2FA este activat. De acum, la login ți se cere și codul din aplicație."); }}>Gata</button>
              </div>
            </div>
          )}

          {step === "idle" && enabled && (
            <>
              <p className="text-fg2 m-0">La fiecare autentificare ți se cere codul din aplicație. Coduri de recuperare rămase: <b className="num text-fg">{account?.recoveryLeft ?? 0}</b>{(account?.recoveryLeft ?? 0) <= 2 && <span className="text-crittext"> — generează altele</span>}.</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-sm" onClick={() => { setStep("regen"); reset(); setMsg(null); }}>Coduri de recuperare noi</button>
                <button className="btn btn-sm btn-danger" onClick={() => { setStep("disable"); reset(); setMsg(null); }}>Dezactivează 2FA</button>
              </div>
            </>
          )}

          {step === "regen" && (
            <div className="flex flex-wrap items-center gap-2">
              <input className="input num !h-10 w-[160px] tracking-widest" inputMode="numeric" autoComplete="one-time-code" placeholder="cod din aplicație" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Cod din aplicație" />
              <button className="btn btn-primary" onClick={() => void regen()} disabled={busy || !code.trim()}>Generează</button>
              <button className="btn" onClick={() => { setStep("idle"); reset(); }}>Anulează</button>
              <span className="text-fg3 w-full text-[12px]">Codurile vechi nu mai sunt valabile.</span>
            </div>
          )}

          {step === "disable" && (
            <div className="flex flex-col gap-2">
              <p className="m-0">Pentru a dezactiva 2FA introdu parola <b>și</b> un cod din aplicație. Celelalte sesiuni vor fi deconectate.</p>
              <div className="flex flex-wrap items-center gap-2">
                <input className="input !h-10 w-[200px]" type="password" autoComplete="current-password" placeholder="parola" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Parola" />
                <input className="input num !h-10 w-[160px] tracking-widest" inputMode="numeric" autoComplete="one-time-code" placeholder="cod din aplicație" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Cod din aplicație" />
                <button className="btn btn-danger" onClick={() => void disable()} disabled={busy || !password || !code.trim()}>Dezactivează</button>
                <button className="btn" onClick={() => { setStep("idle"); reset(); }}>Anulează</button>
              </div>
            </div>
          )}
        </section>

        {/* ───────── parolă ───────── */}
        <section className="border-line flex flex-col gap-2.5 border-t pt-4" aria-label="Schimbă parola">
          <h3 className="m-0 text-[14px] font-semibold">Schimbă parola</h3>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input !h-10 w-[200px]" type="password" autoComplete="current-password" placeholder="parola actuală" value={cur} onChange={(e) => setCur(e.target.value)} aria-label="Parola actuală" />
            <input className="input !h-10 w-[200px]" type="password" autoComplete="new-password" placeholder="parola nouă" value={next} onChange={(e) => setNext(e.target.value)} aria-label="Parola nouă" />
            {enabled && <input className="input num !h-10 w-[160px] tracking-widest" inputMode="numeric" autoComplete="one-time-code" placeholder="cod 2FA" value={pwCode} onChange={(e) => setPwCode(e.target.value)} aria-label="Cod 2FA" />}
            <button className="btn btn-primary" onClick={() => void changePw()} disabled={busy || !cur || !next || (enabled && !pwCode.trim())}>Schimbă</button>
          </div>
          <p className="text-fg3 m-0 text-[12px]">După schimbare, toate celelalte sesiuni (alte browsere/dispozitive) sunt deconectate.</p>
        </section>

        {err && <p role="alert" className="m-0 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2">{err}</p>}
      </div>
    </dialog>
  );
}
