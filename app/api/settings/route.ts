import { NextResponse, type NextRequest } from "next/server";
import { guard, isDenied } from "@/lib/guard";
import { saveSettings, store } from "@/lib/store";
import type { Settings, Thresholds } from "@/lib/types";

const num = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && isFinite(v) && v >= min && v <= max ? v : null);

function parseThr(v: unknown): Thresholds | null {
  const o = v as Partial<Thresholds> | null;
  const w = num(o?.warning, 1, 100), e = num(o?.error, 1, 100), c = num(o?.critical, 1, 100);
  if (w == null || e == null || c == null || !(w < e && e < c)) return null;
  return { warning: w, error: e, critical: c };
}

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  return NextResponse.json(store().settings);
}

export async function PUT(req: NextRequest) {
  const g = await guard(req);
  if (isDenied(g)) return g;
  const b = (await req.json().catch(() => null)) as Partial<Settings> | null;
  const disk = parseThr(b?.disk), mem = parseThr(b?.mem), cpu = parseThr(b?.cpu);
  const cpuSustain = num(b?.cpuSustain, 1, 20), hysteresis = num(b?.hysteresis, 0, 10);
  if (!disk || !mem || !cpu || cpuSustain == null || hysteresis == null)
    return NextResponse.json({ error: "Praguri invalide: trebuie 1–100 și avertizare < eroare < critic" }, { status: 400 });
  const next: Settings = { disk, mem, cpu, cpuSustain: Math.round(cpuSustain), hysteresis };
  saveSettings(next);
  return NextResponse.json(next);
}
