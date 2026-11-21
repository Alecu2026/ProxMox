import "server-only";
import { allAgents, ensureAgentsLoaded, getAgent, isOnline, runOnAgent } from "./agents";
import type { ExecResult, PowerAction } from "./maintenance";
import type { DataSource, FsResult, RawResource, RawTask } from "./sources";

const STARTED_AT = Date.now();
/** Imediat după pornirea dashboard-ului agenții n-au apucat să raporteze: nu declarăm mașinile „căzute” pe nedrept. */
const GRACE_MS = 90_000;

/**
 * Sursa „Agenți”: mașinile trimit singure datele (push). Pentru restul aplicației arată ca o sursă obișnuită
 * (mașini cu CPU/RAM/disc), deci alertele, problemele, istoricul și acțiunile funcționează la fel ca pe Proxmox.
 */
export class AgentSource implements DataSource {
  id = "agents";
  name = "Mașini cu agent";
  url = "agent://local";
  kind = "agent" as const;
  actions = true;

  async resources(): Promise<RawResource[]> {
    await ensureAgentsLoaded();
    const now = Date.now();
    const out: RawResource[] = [];
    for (const rt of allAgents()) {
      if (!rt.rec.reported) continue; // înregistrată dar încă fără primul raport: nu există încă
      const l = rt.last;
      const online = isOnline(rt, now);
      const base: RawResource = { type: "qemu", node: "agents", vmid: rt.rec.seq, name: rt.rec.name, template: 0 };
      if (!online) {
        const grace = !rt.lastAt && now - STARTED_AT < GRACE_MS;
        out.push({ ...base, status: grace ? "unknown" : "stopped", maxcpu: l?.cpus, maxmem: l?.mem?.total });
        continue;
      }
      const root = l!.fs.find((f) => f.mount === "/") ?? l!.fs[0];
      out.push({
        ...base,
        status: "running",
        cpu: (l!.cpu ?? 0) / 100,
        maxcpu: l!.cpus,
        // „folosită” = total − disponibilă (nu include cache-ul reutilizabil, deci nu dă alarme false)
        mem: l!.mem ? Math.max(0, l!.mem.total - l!.mem.available) : undefined,
        maxmem: l!.mem?.total,
        maxdisk: root?.total,
        uptime: l!.boot ? Math.max(0, Math.floor(now / 1000 - l!.boot)) : undefined,
        netin: l!.net?.rx,
        netout: l!.net?.tx,
        diskread: l!.disk?.read,
        diskwrite: l!.disk?.write,
      });
    }
    return out;
  }

  async tasks(): Promise<RawTask[]> {
    return [];
  }

  async fsinfo(_node: string, vmid: number): Promise<FsResult> {
    const rt = getAgent(vmid);
    if (!rt?.last || !isOnline(rt)) return { agent: "not-responding", filesystems: [] };
    return { agent: "ok", filesystems: rt.last.fs.map((f) => ({ mountpoint: f.mount, type: f.type, used: f.used, total: f.total })) };
  }

  async taskLog(): Promise<string[]> {
    return [];
  }

  async power(_node: string, vmid: number, _type: "qemu" | "lxc", action: PowerAction): Promise<{ upid?: string }> {
    const rt = getAgent(vmid);
    if (!rt) throw new Error("Mașina nu mai este înregistrată.");
    if (action === "start") throw new Error("O mașină oprită nu poate fi pornită prin agent (agentul rulează în interiorul ei). Pornește-o din hipervizor (Proxmox etc.) sau fizic.");
    // oprirea „forțată” nu există prin agent: se face un shutdown curat
    await runOnAgent(rt, action === "reboot" ? "reboot" : "shutdown", "", 20);
    return {};
  }

  async exec(_node: string, vmid: number, command: string, timeoutSec: number): Promise<ExecResult> {
    const rt = getAgent(vmid);
    if (!rt) throw new Error("Mașina nu mai este înregistrată.");
    return runOnAgent(rt, "exec", command, timeoutSec);
  }

  async setConfig(): Promise<void> {
    throw new Error("Configurarea VM-ului (Proxmox) nu se aplică mașinilor cu agent.");
  }
}
