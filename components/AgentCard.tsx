"use client";

import { fmtBytes, fmtDuration, fmtTime } from "@/lib/format";
import type { AgentInfo, AgentProc } from "@/lib/types";
import { Ago, useNow } from "./ui";

function Procs({ title, list, what }: { title: string; list: AgentProc[]; what: "cpu" | "mem" }) {
  return (
    <div className="min-w-0">
      <h4 className="text-fg3 m-0 mb-1 text-[11.5px] font-semibold tracking-wide uppercase">{title}</h4>
      {list.length === 0 ? (
        <p className="text-fg3 m-0 text-[12.5px]">—</p>
      ) : (
        <table className="w-full border-collapse text-[12.5px]">
          <tbody>
            {list.map((p) => (
              <tr key={p.pid} className="border-line border-b last:border-b-0">
                <td className="py-1 font-mono">{p.name}</td>
                <td className="text-fg3 num py-1 text-right">PID {p.pid}</td>
                <td className="num py-1 text-right font-semibold">{(what === "cpu" ? p.cpu : p.mem).toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Ce raportează agentul din mașină: sistem, încărcare, procese, servicii căzute. */
export function AgentCard({ info }: { info: AgentInfo }) {
  const now = useNow();
  return (
    <section className="card flex flex-col gap-3 p-4" aria-label="Date de la agent">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="m-0 text-[14px] font-semibold">Date de la agent</h3>
        <span className="text-fg3 num text-[12px]">raport <Ago ts={info.lastReport} /> · la fiecare {info.interval}s · agent v{info.version}</span>
      </div>

      <dl className="m-0 grid grid-cols-2 gap-x-5 gap-y-2.5 text-[13px] md:grid-cols-4">
        {[
          ["Sistem", info.os || "—"],
          ["Kernel", info.kernel || "—"],
          ["Adresă (văzută de dashboard)", info.ip ?? "—"],
          ["Pornit la", info.boot ? `${fmtTime(info.boot * 1000)} (${fmtDuration((now || info.lastReport) / 1000 - info.boot)})` : "—"],
          ["Încărcare 1/5/15 min", info.load ? `${info.load.map((x) => x.toFixed(2)).join(" / ")} · ${info.cpus} nuclee` : "—"],
          ["RAM disponibil", info.memAvailable != null ? fmtBytes(info.memAvailable) : "—"],
          ["Swap folosit", info.swapTotal ? `${fmtBytes(info.swapUsed ?? 0)} din ${fmtBytes(info.swapTotal)}` : "fără swap"],
          ["Comenzi personalizate", info.customAllowed ? "permise" : "dezactivate"],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-fg3 mb-0.5 text-[11.5px] uppercase tracking-wide">{k}</dt>
            <dd className="m-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>

      {info.failedUnits.length > 0 && (
        <div role="alert" className="rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-[13px]">
          <b>Servicii căzute (systemd):</b> {info.failedUnits.map((u) => <code key={u} className="mr-2">{u}</code>)}
          <span className="text-fg2"> — vezi „Probleme și soluții” de mai sus pentru repornire și jurnal.</span>
        </div>
      )}
      {info.rebootRequired && <p className="bg-surface2 border-line m-0 rounded-lg border px-3 py-2 text-[12.5px]">Update-uri instalate: mașina cere o repornire ca să se aplice complet.</p>}

      <div className="grid gap-4 md:grid-cols-2">
        <Procs title="Top procese după CPU" list={info.topCpu} what="cpu" />
        <Procs title="Top procese după RAM" list={info.topMem} what="mem" />
      </div>
    </section>
  );
}
