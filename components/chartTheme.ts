"use client";

import { useMemo, useSyncExternalStore } from "react";
import {
  ArcElement, BarController, BarElement, CategoryScale, Chart, DoughnutController, Filler, LineController, LineElement, LinearScale, PointElement, Tooltip,
} from "chart.js";

// Înregistrăm doar ce folosim (bundle mic).
Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip, DoughnutController, ArcElement, BarController, BarElement);

export interface ChartTheme {
  accent: string;
  series2: string;
  grid: string;
  axis: string;
  fg: string;
  fg2: string;
  fg3: string;
  surface: string;
  surface3: string;
  line: string;
  ok: string;
  warn: string;
  err: string;
  crit: string;
}

const FALLBACK: ChartTheme = {
  accent: "#2a78d6", series2: "#eb6834", grid: "#e1e0d9", axis: "#c3c2b7", fg: "#0b0b0b", fg2: "#52514e", fg3: "#7a7971",
  surface: "#fcfcfb", surface3: "#e7e6e0", line: "rgba(11,11,11,0.1)", ok: "#0ca30c", warn: "#fab219", err: "#ec835a", crit: "#d03b3b",
};

const VARS: Record<keyof ChartTheme, string> = {
  accent: "--accent", series2: "--series-2", grid: "--grid", axis: "--axis", fg: "--fg", fg2: "--fg-2", fg3: "--fg-3", surface: "--surface",
  surface3: "--surface-3", line: "--line", ok: "--ok", warn: "--warn", err: "--err", crit: "--crit",
};

function read(): string {
  const cs = getComputedStyle(document.documentElement);
  return (Object.values(VARS) as string[]).map((v) => cs.getPropertyValue(v).trim()).join("|");
}

function subscribe(cb: () => void) {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    mq.removeEventListener("change", cb);
    mo.disconnect();
  };
}

/** Culorile graficelor vin din tokenii CSS ai aplicației și se actualizează la schimbarea temei (light/dark). */
export function useChartTheme(): ChartTheme {
  const key = useSyncExternalStore(subscribe, read, () => "");
  return useMemo(() => {
    if (!key) return FALLBACK;
    const parts = key.split("|");
    const out = { ...FALLBACK };
    (Object.keys(VARS) as (keyof ChartTheme)[]).forEach((k, i) => {
      if (parts[i]) out[k] = parts[i];
    });
    return out;
  }, [key]);
}

export function alpha(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export { Chart };
