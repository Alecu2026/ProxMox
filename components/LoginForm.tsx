"use client";

import { useState, type FormEvent } from "react";

interface Resp {
  error?: string;
  need2fa?: boolean;
  challenge?: string;
  expired?: boolean;
  retryAfter?: number;
}

const waitText = (s?: number) => (s ? ` Reîncearcă peste ${s >= 120 ? `${Math.ceil(s / 60)} minute` : `${s} secunde`}.` : "");

export default function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(url: string, body: unknown): Promise<{ ok: boolean; status: number; j: Resp | null }> {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status, j: (await res.json().catch(() => null)) as Resp | null };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = challenge ? await post("/api/auth/2fa", { challenge, code }) : await post("/api/auth/login", { email, password });
      if (r.ok && r.j?.need2fa && r.j.challenge) {
        setChallenge(r.j.challenge);
        setCode("");
        setBusy(false);
        return;
      }
      if (r.ok) {
        window.location.replace("/"); // navigare completă: sesiunea nouă + proxy
        return;
      }
      if (r.j?.expired) {
        setChallenge(null);
        setPassword("");
      }
      setError(r.status === 429 ? `${r.j?.error ?? "Prea multe încercări."}${waitText(r.j?.retryAfter)}` : (r.j?.error ?? "Autentificare eșuată"));
    } catch {
      setError("Nu mă pot conecta la server");
    }
    setBusy(false);
  }

  if (challenge) {
    return (
      <form onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
        <p className="text-fg2 m-0 text-[13px] leading-relaxed">
          {recovery ? "Introdu unul dintre codurile de recuperare (de unică folosință), de forma " : "Introdu codul de 6 cifre din aplicația de autentificare (Google Authenticator, Authy, 1Password…)."}
          {recovery && <code>a1b2c-d3e4f</code>}
        </p>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          {recovery ? "Cod de recuperare" : "Cod de verificare"}
          <input
            className="input !h-10 num tracking-widest"
            name="code"
            inputMode={recovery ? "text" : "numeric"}
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={recovery ? 12 : 7}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={recovery ? "a1b2c-d3e4f" : "123 456"}
          />
        </label>
        {error && (
          <p role="alert" className="rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-[13px]">
            {error}
          </p>
        )}
        <button className="btn btn-primary !h-10" type="submit" disabled={busy || !code.trim()}>
          {busy ? "Se verifică…" : "Verifică"}
        </button>
        <div className="flex justify-between text-[12.5px]">
          <button type="button" className="text-link cursor-pointer hover:underline" onClick={() => { setRecovery((r) => !r); setCode(""); setError(null); }}>
            {recovery ? "Folosește codul din aplicație" : "Am pierdut telefonul — cod de recuperare"}
          </button>
          <button type="button" className="text-fg3 cursor-pointer hover:underline" onClick={() => { setChallenge(null); setCode(""); setError(null); setPassword(""); }}>
            Înapoi
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Email
        <input className="input !h-10" type="email" name="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nume@exemplu.ro" />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Parolă
        <input className="input !h-10" type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && (
        <p role="alert" className="rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-[13px]">
          {error}
        </p>
      )}
      <button className="btn btn-primary !h-10 mt-1" type="submit" disabled={busy || !email || !password}>
        {busy ? "Se verifică…" : "Autentificare"}
      </button>
    </form>
  );
}
