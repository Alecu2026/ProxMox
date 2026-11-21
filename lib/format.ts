// Formatări partajate (server + client).
export function fmtBytes(n: number | null | undefined, digits = 1): string {
  if (n == null || !isFinite(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let v = Math.abs(n);
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${(n < 0 ? -v : v).toFixed(i === 0 ? 0 : digits)} ${u[i]}`;
}

export function fmtRate(n: number | null | undefined): string {
  return n == null ? "—" : `${fmtBytes(n)}/s`;
}

export function fmtPct(n: number | null | undefined, digits = 0): string {
  return n == null || !isFinite(n) ? "—" : `${n.toFixed(digits)}%`;
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec == null || !isFinite(sec) || sec < 0) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}z ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${Math.floor(sec % 60)}s`;
  return `${Math.floor(sec)}s`;
}

/** „acum 5s”, „acum 3m”, „acum 2h”, „acum 4z” */
export function fmtAgo(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return "niciodată";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "acum";
  if (s < 60) return `acum ${s}s`;
  if (s < 3600) return `acum ${Math.floor(s / 60)}m`;
  if (s < 86400) return `acum ${Math.floor(s / 3600)}h`;
  return `acum ${Math.floor(s / 86400)}z`;
}

const pad = (n: number) => String(n).padStart(2, "0");
export function fmtTime(ts: number | null | undefined, withDate = true): string {
  if (!ts) return "—";
  const d = new Date(ts);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withDate ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${t}` : t;
}
