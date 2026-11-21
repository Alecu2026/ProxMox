"use client";

import { memo, useEffect, useRef } from "react";
import type { Chart as ChartType, Plugin } from "chart.js";
import { fmtTime } from "@/lib/format";
import { alpha, Chart, useChartTheme } from "./chartTheme";

export interface Series {
  name: string;
  /** "accent" | "series2" — culoarea vine din temă */
  color: "accent" | "series2";
  values: (number | null)[];
}

interface Props {
  title: string;
  t: number[];
  series: Series[];
  /** domeniu fix (ex. [0,100] pentru procente); altfel automat de la 0 */
  domain?: [number, number];
  format: (v: number) => string;
  height?: number;
  /** praguri desenate ca linii punctate (ex. 75/85/95) */
  refLines?: number[];
}

/** Grafic în timp cu Chart.js: tooltip pe toate seriile, crosshair, praguri punctate, teme light/dark. */
export const LineChart = memo(function LineChart({ title, t, series, domain, format, height = 150, refLines }: Props) {
  const theme = useChartTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<ChartType<"line"> | null>(null);
  // valori „vii” citite de callback-uri fără a recrea graficul
  const live = useRef({ t, format, refLines, series });
  useEffect(() => {
    live.current = { t, format, refLines, series };
  });
  const dMin = domain?.[0] ?? 0;
  const dMax = domain?.[1];

  // creare (și recreare doar când se schimbă tema sau domeniul)
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const color = (c: Series["color"]) => (c === "accent" ? theme.accent : theme.series2);

    const guides: Plugin<"line"> = {
      id: "pvGuides",
      afterDatasetsDraw(c) {
        const { ctx, chartArea: a, scales } = c;
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = alpha(theme.fg3.startsWith("#") ? theme.fg3 : "#7a7971", 0.7);
        ctx.lineWidth = 1;
        for (const v of live.current.refLines ?? []) {
          const y = scales.y.getPixelForValue(v);
          if (y < a.top || y > a.bottom) continue;
          ctx.beginPath();
          ctx.moveTo(a.left, y);
          ctx.lineTo(a.right, y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        const active = c.tooltip?.getActiveElements();
        if (active?.length) {
          const x = active[0].element.x;
          ctx.strokeStyle = theme.axis;
          ctx.beginPath();
          ctx.moveTo(x, a.top);
          ctx.lineTo(x, a.bottom);
          ctx.stroke();
        }
        ctx.restore();
      },
    };

    chart.current = new Chart(el, {
      type: "line",
      data: { labels: [], datasets: [] },
      plugins: [guides],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 4, right: 2 } },
        elements: { line: { borderWidth: 2, tension: 0.25, borderJoinStyle: "round" }, point: { radius: 0, hoverRadius: 4, hitRadius: 12 } },
        spanGaps: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: theme.surface,
            titleColor: theme.fg3,
            bodyColor: theme.fg,
            borderColor: theme.line,
            borderWidth: 1,
            padding: 9,
            boxPadding: 4,
            usePointStyle: true,
            callbacks: {
              title: (items) => fmtTime(live.current.t[items[0]?.dataIndex ?? 0], false),
              label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y == null ? "—" : live.current.format(ctx.parsed.y)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: theme.axis },
            ticks: { color: theme.fg3, maxTicksLimit: 5, maxRotation: 0, font: { size: 10 } },
          },
          y: {
            min: dMin,
            max: dMax,
            grid: { color: theme.grid },
            border: { display: false },
            ticks: { color: theme.fg3, maxTicksLimit: 4, font: { size: 10 }, callback: (v) => live.current.format(Number(v)) },
          },
        },
      },
    });
    const c = chart.current;
    // datele inițiale ale acestei instanțe
    c.data.labels = live.current.t.map((x) => fmtTime(x, false));
    c.data.datasets = live.current.series.map((s, i) => ({
      label: s.name,
      data: s.values as number[],
      borderColor: color(s.color),
      backgroundColor: i === 0 && live.current.series.length === 1 ? alpha(color(s.color), 0.12) : "transparent",
      fill: i === 0 && live.current.series.length === 1 ? "origin" : false,
      pointBackgroundColor: color(s.color),
    }));
    c.update("none");
    return () => {
      c.destroy();
      chart.current = null;
    };
  }, [theme, dMin, dMax]);

  // actualizare ușoară la fiecare citire nouă (fără recreare, fără animație)
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    c.data.labels = t.map((x) => fmtTime(x, false));
    series.forEach((s, i) => {
      if (c.data.datasets[i]) c.data.datasets[i].data = s.values as number[];
    });
    c.update("none");
  }, [t, series]);

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      <figcaption className="flex items-center justify-between gap-2 text-[12px]">
        <span className="font-semibold">{title}</span>
        <span className="text-fg2 flex items-center gap-3">
          {series.map((s) => {
            const last = [...s.values].reverse().find((v) => v != null);
            return (
              <span key={s.name} className="flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color === "accent" ? "var(--accent)" : "var(--series-2)" }} />
                {series.length > 1 && <span>{s.name}</span>}
                <span className="num text-fg font-medium">{last == null ? "—" : format(last)}</span>
              </span>
            );
          })}
        </span>
      </figcaption>
      <div className="relative" style={{ height }}>
        <canvas ref={canvas} role="img" aria-label={`${title}: grafic în timp`} />
        {t.length < 2 && <div className="text-fg3 absolute inset-0 grid place-items-center text-[12px]">Se adună date…</div>}
      </div>
    </figure>
  );
});
