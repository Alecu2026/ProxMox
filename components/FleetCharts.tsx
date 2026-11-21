"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Chart as ChartType, Plugin } from "chart.js";
import type { EntitySummary, Settings, Thresholds } from "@/lib/types";
import { Chart, useChartTheme } from "./chartTheme";

type Bucket = "ok" | "warning" | "error" | "critical" | "stopped" | "unknown";
type Metric = "disk" | "mem" | "cpu";

const BUCKET_LABEL: Record<Bucket, string> = { ok: "În regulă", warning: "Avertizare", error: "Eroare", critical: "Critic", stopped: "Oprite", unknown: "Necunoscut" };
const METRIC_LABEL: Record<Metric, string> = { disk: "Disc", mem: "RAM", cpu: "CPU" };

function bucketOf(e: EntitySummary): Bucket {
  if (e.severity === "critical") return "critical";
  if (e.severity === "error") return "error";
  if (e.severity === "warning") return "warning";
  if (e.status === "running") return "ok";
  if (e.status === "stopped") return "stopped";
  return "unknown";
}

const valueOf = (e: EntitySummary, m: Metric) => (m === "disk" ? e.diskPct : m === "mem" ? e.memPct : e.cpu);

export function FleetCharts({
  machines, settings, onOpen, onPickBucket,
}: {
  machines: EntitySummary[];
  settings: Settings;
  onOpen: (id: string) => void;
  onPickBucket: (b: Bucket) => void;
}) {
  const theme = useChartTheme();
  const [metric, setMetric] = useState<Metric>("disk");

  const counts = useMemo(() => {
    const c: Record<Bucket, number> = { ok: 0, warning: 0, error: 0, critical: 0, stopped: 0, unknown: 0 };
    machines.forEach((m) => c[bucketOf(m)]++);
    return c;
  }, [machines]);

  const top = useMemo(
    () =>
      machines
        .map((m) => ({ m, v: valueOf(m, metric) }))
        .filter((x): x is { m: EntitySummary; v: number } => x.v != null)
        .sort((a, b) => b.v - a.v)
        .slice(0, 6),
    [machines, metric],
  );

  const bucketColor = (b: Bucket) => ({ ok: theme.ok, warning: theme.warn, error: theme.err, critical: theme.crit, stopped: theme.axis, unknown: theme.fg3 })[b];
  const levelColor = (v: number, t: Thresholds) => (v >= t.critical ? theme.crit : v >= t.error ? theme.err : v >= t.warning ? theme.warn : theme.accent);

  const live = useRef({ top, onOpen, settings, metric });
  useEffect(() => {
    live.current = { top, onOpen, settings, metric };
  });

  /* ── doughnut ── */
  const dCanvas = useRef<HTMLCanvasElement>(null);
  const dChart = useRef<ChartType<"doughnut"> | null>(null);
  const total = machines.length;
  const liveTotal = useRef(total);
  useEffect(() => {
    liveTotal.current = total;
  });
  useEffect(() => {
    const el = dCanvas.current;
    if (!el) return;
    const center: Plugin<"doughnut"> = {
      id: "pvCenter",
      afterDraw(c) {
        const { ctx, chartArea: a } = c;
        const cx = (a.left + a.right) / 2;
        const cy = (a.top + a.bottom) / 2;
        ctx.save();
        ctx.textAlign = "center";
        ctx.fillStyle = theme.fg;
        ctx.font = "600 26px system-ui, sans-serif";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(String(liveTotal.current), cx, cy + 6);
        ctx.fillStyle = theme.fg3;
        ctx.font = "12px system-ui, sans-serif";
        ctx.fillText("mașini", cx, cy + 24);
        ctx.restore();
      },
    };
    dChart.current = new Chart(el, {
      type: "doughnut",
      data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderColor: theme.surface, borderWidth: 2, hoverOffset: 4 }] },
      plugins: [center],
      options: {
        responsive: true, maintainAspectRatio: false, cutout: "70%", animation: { duration: 300 },
        plugins: { legend: { display: false }, tooltip: { backgroundColor: theme.surface, titleColor: theme.fg3, bodyColor: theme.fg, borderColor: theme.line, borderWidth: 1, padding: 9 } },
      },
    });
    const c = dChart.current;
    return () => {
      c.destroy();
      dChart.current = null;
    };
  }, [theme]);

  useEffect(() => {
    const c = dChart.current;
    if (!c) return;
    const order = (Object.keys(BUCKET_LABEL) as Bucket[]).filter((b) => counts[b] > 0);
    c.data.labels = order.map((b) => BUCKET_LABEL[b]);
    const ds = c.data.datasets[0];
    ds.data = order.map((b) => counts[b]);
    ds.backgroundColor = order.map(bucketColor);
    ds.borderColor = theme.surface;
    c.update();
  }, [counts, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── top utilizare (bare orizontale) ── */
  const bCanvas = useRef<HTMLCanvasElement>(null);
  const bChart = useRef<ChartType<"bar"> | null>(null);
  useEffect(() => {
    const el = bCanvas.current;
    if (!el) return;
    const labels: Plugin<"bar"> = {
      id: "pvBarLabels",
      afterDatasetsDraw(c) {
        const { ctx } = c;
        ctx.save();
        ctx.fillStyle = theme.fg;
        ctx.font = "600 11px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        c.getDatasetMeta(0).data.forEach((bar, i) => {
          const v = c.data.datasets[0].data[i] as number;
          ctx.fillText(`${v.toFixed(0)}%`, bar.x + 6, bar.y);
        });
        ctx.restore();
      },
    };
    bChart.current = new Chart(el, {
      type: "bar",
      data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderRadius: 4, barThickness: 14 }] },
      plugins: [labels],
      options: {
        indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
        layout: { padding: { right: 34 } },
        onClick: (_e, els) => {
          const i = els[0]?.index;
          if (i != null) live.current.onOpen(live.current.top[i].m.id);
        },
        onHover: (e, els) => {
          const t = e.native?.target as HTMLElement | undefined;
          if (t) t.style.cursor = els.length ? "pointer" : "default";
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: theme.surface, titleColor: theme.fg3, bodyColor: theme.fg, borderColor: theme.line, borderWidth: 1, padding: 9,
            callbacks: { label: (ctx) => `${METRIC_LABEL[live.current.metric]}: ${(ctx.parsed.x ?? 0).toFixed(1)}%` },
          },
        },
        scales: {
          x: { min: 0, max: 100, grid: { color: theme.grid }, border: { display: false }, ticks: { color: theme.fg3, maxTicksLimit: 5, font: { size: 10 }, callback: (v) => `${v}%` } },
          y: { grid: { display: false }, border: { color: theme.axis }, ticks: { color: theme.fg2, font: { size: 11.5 } } },
        },
      },
    });
    const c = bChart.current;
    return () => {
      c.destroy();
      bChart.current = null;
    };
  }, [theme]);

  useEffect(() => {
    const c = bChart.current;
    if (!c) return;
    const t = settings[metric];
    c.data.labels = top.map((x) => x.m.name);
    const ds = c.data.datasets[0];
    ds.data = top.map((x) => x.v);
    ds.backgroundColor = top.map((x) => levelColor(x.v, t));
    c.update();
  }, [top, metric, settings, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]" aria-label="Grafice de ansamblu">
      <div className="card flex min-w-0 items-center gap-4 p-4">
        <div className="relative size-[150px] shrink-0">
          <canvas ref={dCanvas} role="img" aria-label="Distribuția stării mașinilor" />
        </div>
        <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-1 p-0">
          {(Object.keys(BUCKET_LABEL) as Bucket[]).map((b) => (
            <li key={b}>
              <button className="row-btn hover:bg-surface2 flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-[12.5px] disabled:cursor-default disabled:opacity-40" disabled={!counts[b]} onClick={() => onPickBucket(b)}>
                <span className="inline-block size-2.5 rounded-sm" style={{ background: bucketColor(b) }} />
                <span className="flex-1">{BUCKET_LABEL[b]}</span>
                <b className="num">{counts[b]}</b>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="card min-w-0 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-[13px] font-semibold">Cele mai încărcate mașini</h2>
          <div className="ml-auto flex gap-1" role="group" aria-label="Metrică">
            {(Object.keys(METRIC_LABEL) as Metric[]).map((k) => (
              <button key={k} className="chip" aria-pressed={metric === k} onClick={() => setMetric(k)}>
                {METRIC_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <div className="relative" style={{ height: Math.max(90, top.length * 26 + 28) }}>
          <canvas ref={bCanvas} role="img" aria-label={`Top ${METRIC_LABEL[metric]}`} />
          {top.length === 0 && <div className="text-fg3 absolute inset-0 grid place-items-center text-[12.5px]">Nu există încă date pentru {METRIC_LABEL[metric]}.</div>}
        </div>
      </div>
    </section>
  );
}

export type { Bucket };
