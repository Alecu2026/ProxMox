"use client";

import { memo, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { fmtAgo } from "@/lib/format";
import type { Entity, Severity, Thresholds } from "@/lib/types";

/* ───────── ceas partajat: un singur setInterval pentru toate „acum Xs” ───────── */
let nowVal = 0;
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
function subscribe(cb: () => void) {
  subs.add(cb);
  if (!timer) {
    nowVal = Date.now();
    timer = setInterval(() => {
      nowVal = Date.now();
      subs.forEach((f) => f());
    }, 1000);
  }
  return () => {
    subs.delete(cb);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => nowVal || (nowVal = Date.now()), () => 0);
}

/** „acum 5s” care se actualizează singur, fără să re-randeze părinții. */
export const Ago = memo(function Ago({ ts, className }: { ts: number | null | undefined; className?: string }) {
  const now = useNow();
  return (
    <span className={className} title={ts ? new Date(ts).toLocaleString("ro-RO") : undefined} suppressHydrationWarning>
      {now ? fmtAgo(ts, now) : "—"}
    </span>
  );
});

/* ───────── severitate ───────── */
export const SEV_LABEL: Record<Severity, string> = { info: "Info", warning: "Avertizare", error: "Eroare", critical: "Critic" };
export const SEV_COLOR: Record<Severity, string> = { info: "var(--info)", warning: "var(--warn)", error: "var(--err)", critical: "var(--crit)" };

export function SevIcon({ sev, size = 12 }: { sev: Severity; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", fill: "currentColor", "aria-hidden": true } as const;
  if (sev === "critical")
    return (
      <svg {...p}>
        <path d="M5.2 1h5.6L15 5.2v5.6L10.8 15H5.2L1 10.8V5.2zM7.2 4h1.6v5H7.2zm0 6.2h1.6v1.6H7.2z" />
      </svg>
    );
  if (sev === "error")
    return (
      <svg {...p}>
        <path d="M8 .8 15.2 8 8 15.2.8 8zM7.2 4h1.6v5H7.2zm0 6.2h1.6v1.6H7.2z" />
      </svg>
    );
  if (sev === "warning")
    return (
      <svg {...p}>
        <path d="M8 1.2 15.4 14H.6zM7.2 6h1.6v4H7.2zm0 5h1.6v1.6H7.2z" />
      </svg>
    );
  return (
    <svg {...p}>
      <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm-.8 3h1.6v1.6H7.2zm0 3h1.6v5H7.2z" />
    </svg>
  );
}

export const SevBadge = memo(function SevBadge({ sev, label, muted }: { sev: Severity; label?: string; muted?: boolean }) {
  return (
    <span className="badge" style={{ "--c": SEV_COLOR[sev], opacity: muted ? 0.6 : 1 } as CSSProperties}>
      <span style={{ color: SEV_COLOR[sev] }}>
        <SevIcon sev={sev} />
      </span>
      {label ?? SEV_LABEL[sev]}
    </span>
  );
});

/* ───────── stare mașină ───────── */
const STATUS: Record<Entity["status"], { label: string; color: string; shape: "tri" | "sq" | "q" | "dot" | "x" }> = {
  running: { label: "Pornită", color: "var(--ok)", shape: "tri" },
  online: { label: "Online", color: "var(--ok)", shape: "dot" },
  stopped: { label: "Oprită", color: "var(--fg-3)", shape: "sq" },
  offline: { label: "Offline", color: "var(--crit)", shape: "x" },
  unknown: { label: "Necunoscut", color: "var(--fg-3)", shape: "q" },
  missing: { label: "Dispărută", color: "var(--warn)", shape: "q" },
};
export const StatusPill = memo(function StatusPill({ status, pending }: { status: Entity["status"]; pending?: string | null }) {
  if (pending)
    return (
      <span className="badge" style={{ "--c": "var(--info)" } as CSSProperties}>
        <span className="live-dot" style={{ "--c": "var(--info)" } as CSSProperties} />
        {pending}
      </span>
    );
  const s = STATUS[status];
  return (
    <span className="badge" style={{ "--c": s.color } as CSSProperties}>
      <svg width="10" height="10" viewBox="0 0 10 10" fill={s.color} aria-hidden>
        {s.shape === "tri" && <path d="M2 1l7 4-7 4z" />}
        {s.shape === "sq" && <rect x="1.5" y="1.5" width="7" height="7" rx="1" />}
        {s.shape === "dot" && <circle cx="5" cy="5" r="4" />}
        {s.shape === "x" && <path d="M1.5 3l1.5-1.5L5 3.5l2-2L8.5 3l-2 2 2 2L7 8.5 5 6.5l-2 2L1.5 7l2-2z" />}
        {s.shape === "q" && <path d="M5 1a3 3 0 0 0-3 3h1.5a1.5 1.5 0 1 1 2 1.4C5.7 5.7 5 6 5 7h1.5c0-.5.3-.7.8-1A3 3 0 0 0 5 1zM4.3 8h1.5v1.5H4.3z" />}
      </svg>
      {s.label}
    </span>
  );
});

/* ───────── bară cu praguri ───────── */
export function levelColor(pct: number | null, t: Thresholds): string {
  if (pct == null) return "var(--fg-3)";
  if (pct >= t.critical) return "var(--crit)";
  if (pct >= t.error) return "var(--err)";
  if (pct >= t.warning) return "var(--warn)";
  return "var(--accent)";
}

export const Bar = memo(function Bar({ pct, t, ticks = false, height = 6, label }: { pct: number | null; t: Thresholds; ticks?: boolean; height?: number; label?: string }) {
  const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div className="relative w-full rounded-full" style={{ height, background: "var(--surface-3)" }} role="meter" aria-label={label ?? "Utilizare"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)}>
      <div className="h-full rounded-full" style={{ width: `${v}%`, background: levelColor(pct, t), transition: "width .4s ease, background .3s" }} />
      {ticks &&
        [t.warning, t.error, t.critical].map((x) => (
          <span key={x} className="absolute top-[-2px] bottom-[-2px] w-px" style={{ left: `${x}%`, background: "var(--fg-3)", opacity: 0.55 }} />
        ))}
    </div>
  );
});

/* ───────── sparkline ───────── */
export const Sparkline = memo(function Sparkline({ values, w = 84, h = 24, color = "var(--accent)" }: { values: number[]; w?: number; h?: number; color?: string }) {
  if (values.length < 2) return <svg width={w} height={h} aria-hidden />;
  const max = Math.max(100, ...values) || 100;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (Math.min(v, max) / max) * (h - 4)).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="shrink-0">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
});

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={`skeleton ${className ?? ""}`} style={style} />;
}

export function Empty({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="text-fg3 flex flex-col items-center gap-2 px-4 py-10 text-center text-[13px]">
      {icon}
      {children}
    </div>
  );
}

export function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}
export const ICONS = {
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  bellOff: "M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17 17 0 0 1 18 8a6 6 0 0 0-9.3-5M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M2 2l20 20",
  sound: "M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  mute: "M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  close: "M18 6 6 18M6 6l12 12",
  search: "M21 21l-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  trash: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
  check: "M20 6 9 17l-5-5",
  pin: "M12 17v5M9 3h6l-1 7 3 3v2H7v-2l3-3z",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  chevron: "M9 18l6-6-6-6",
} as const;
