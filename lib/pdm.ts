import "server-only";
import type { DataSource, FsResult, RawResource, RawTask } from "./sources";
import type { ExecResult } from "./maintenance";

/**
 * Proxmox Datacenter Manager (PDM): un singur punct de acces pentru toate serverele adăugate în el. DOAR CITIRE.
 * Fiecare „remote” din PDM apare în dashboard ca un server separat.
 * Limitare: PDM nu expune QEMU guest agent, deci pentru VM-uri nu există partiții/ocupare disc din interior.
 *
 * Variabile de mediu:
 *   PDM_URL, PDM_TOKEN_ID (user@realm!nume), PDM_TOKEN_SECRET
 *   PDM_USERNAME, PDM_PASSWORD  — opțional, rezervă dacă tokenul nu are (încă) drepturi în PDM
 *   PDM_EXCLUDE                 — remote-uri ignorate, separate prin virgulă (ex. cele conectate deja direct)
 */
interface PdmConfig {
  url: string;
  tokenId?: string;
  tokenSecret?: string;
  username?: string;
  password?: string;
  exclude: Set<string>;
}

export function loadPdmConfig(): PdmConfig | null {
  const env = (k: string) => process.env[k]?.trim() || undefined;
  const url = env("PDM_URL")?.replace(/\/+$/, "");
  const cfg = {
    tokenId: env("PDM_TOKEN_ID"),
    tokenSecret: env("PDM_TOKEN_SECRET"),
    username: env("PDM_USERNAME"),
    password: env("PDM_PASSWORD"),
  };
  if (!url || !((cfg.tokenId && cfg.tokenSecret) || (cfg.username && cfg.password))) return null;
  return { url, ...cfg, exclude: new Set((env("PDM_EXCLUDE") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) };
}

interface PdmResource {
  type: string;
  node: string;
  vmid?: number;
  name?: string;
  storage?: string;
  status?: string;
  template?: boolean;
  tags?: string[] | string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
}
interface PdmRemote {
  remote: string;
  resources: PdmResource[];
  error?: string;
}

const TYPES: Record<string, RawResource["type"]> = { "pve-node": "node", "pve-qemu": "qemu", "pve-lxc": "lxc", "pve-storage": "storage" };
const LIST_TTL = 8_000;
const TASKS_TTL = 30_000;
const NODE_TTL = 60_000;
const TICKET_TTL = 60 * 60_000; // biletul PDM expiră după 2 ore
const TOKEN_RETRY = 5 * 60_000; // cât timp folosim contul înainte să mai încercăm tokenul

class PdmError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export class PdmHub {
  private ticket: { headers: Record<string, string>; at: number } | null = null;
  private tokenDeniedAt = 0;
  private cache: { at: number; data: Promise<PdmRemote[]> } | null = null;

  constructor(readonly cfg: PdmConfig) {}

  private async fetchJson<T>(path: string, headers: Record<string, string>, init: RequestInit = {}): Promise<{ data: T; res: Response }> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.url}/api2/json${path}`, { ...init, headers, signal: AbortSignal.timeout(20_000), cache: "no-store" });
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      throw new PdmError(`Datacenter Manager nu răspunde${cause ? ` (${cause})` : ""}`);
    }
    const text = await res.text();
    if (!res.ok) throw new PdmError(`Datacenter Manager: ${text.slice(0, 200) || res.statusText}`, res.status);
    try {
      return { data: (JSON.parse(text) as { data: T }).data, res };
    } catch {
      throw new PdmError("Răspuns invalid de la Datacenter Manager");
    }
  }

  private async login(): Promise<Record<string, string>> {
    if (this.ticket && Date.now() - this.ticket.at < TICKET_TTL) return this.ticket.headers;
    const { data, res } = await this.fetchJson<{ "ticket-info"?: string; CSRFPreventionToken: string }>("/access/ticket", { "content-type": "application/json" }, {
      method: "POST",
      body: JSON.stringify({ username: this.cfg.username, password: this.cfg.password }),
    });
    const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
    if (data["ticket-info"]) cookies.push(`__Host-PDMAuthCookie=${encodeURIComponent(data["ticket-info"])}`);
    this.ticket = { headers: { Cookie: cookies.join("; "), CSRFPreventionToken: data.CSRFPreventionToken }, at: Date.now() };
    return this.ticket.headers;
  }

  /** GET cu token; dacă tokenul nu are drepturi și există utilizator/parolă, folosește contul. */
  async get<T>(path: string): Promise<T> {
    const { tokenId, tokenSecret, username, password } = this.cfg;
    const hasUser = !!(username && password);
    if (tokenId && tokenSecret && Date.now() - this.tokenDeniedAt > TOKEN_RETRY) {
      try {
        return (await this.fetchJson<T>(path, { Authorization: `PDMAPIToken=${tokenId}:${tokenSecret}` })).data;
      } catch (e) {
        const status = (e as PdmError).status;
        if (status !== 401 && status !== 403) throw e;
        if (!hasUser) throw new PdmError("Tokenul nu are drepturi în Datacenter Manager: adaugă-i rolul Auditor pe calea / (Access Control → Permissions).", status);
        this.tokenDeniedAt = Date.now();
      }
    }
    if (!hasUser) throw new PdmError("Tokenul nu are drepturi în Datacenter Manager.", 403);
    try {
      return (await this.fetchJson<T>(path, await this.login())).data;
    } catch (e) {
      if ((e as PdmError).status === 401) this.ticket = null; // bilet expirat: reautentificare la următoarea cerere
      throw e;
    }
  }

  /** Toate resursele, pentru toate serverele, dintr-o singură cerere (partajată între surse). */
  list(): Promise<PdmRemote[]> {
    if (!this.cache || Date.now() - this.cache.at > LIST_TTL) this.cache = { at: Date.now(), data: this.get<PdmRemote[]>("/resources/list?max-age=10") };
    return this.cache.data;
  }

  async remoteIds(): Promise<string[]> {
    return (await this.list()).map((r) => r.remote).filter((r) => !this.cfg.exclude.has(r));
  }
}

const readOnly = () => Promise.reject(new Error("Serverul e citit prin Datacenter Manager: doar citire."));

abstract class PdmBase implements DataSource {
  kind = "proxmox" as const;
  actions = false;
  url: string;
  constructor(protected hub: PdmHub, public id: string, public name: string) {
    this.url = hub.cfg.url;
  }
  abstract resources(): Promise<RawResource[]>;
  tasks(): Promise<RawTask[]> {
    return Promise.resolve([]);
  }
  fsinfo(): Promise<FsResult> {
    return Promise.resolve({ agent: "n/a", filesystems: [] });
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  taskLog(..._: [node: string, upid: string]): Promise<string[]> {
    return Promise.resolve([]);
  }
  power = readOnly as DataSource["power"];
  setConfig = readOnly as DataSource["setConfig"];
  exec = readOnly as unknown as () => Promise<ExecResult>;
}

/** Starea conexiunii cu PDM însuși (fără resurse proprii): dacă nu răspunde, apare o alertă clară. */
export class PdmStatusSource extends PdmBase {
  constructor(hub: PdmHub) {
    super(hub, "dc", "Datacenter Manager");
  }
  async resources(): Promise<RawResource[]> {
    await this.hub.list();
    return [];
  }
}

export class PdmRemoteSource extends PdmBase {
  private taskCache: { at: number; data: RawTask[] } = { at: 0, data: [] };
  private rootfs = new Map<string, { at: number; disk?: number; maxdisk?: number }>();

  /** Discul de sistem al nodului (lista de resurse nu îl conține). La unele servere PDM primește răspuns gol: rămâne necunoscut. */
  private async nodeDisk(node: string): Promise<{ disk?: number; maxdisk?: number }> {
    const hit = this.rootfs.get(node);
    if (hit && Date.now() - hit.at < NODE_TTL) return hit;
    let next: { at: number; disk?: number; maxdisk?: number } = { at: Date.now() };
    try {
      const st = await this.hub.get<{ rootfs?: { used?: number; total?: number } }>(`/pve/remotes/${encodeURIComponent(this.remote)}/nodes/${encodeURIComponent(node)}/status`);
      next = { at: Date.now(), disk: st.rootfs?.used, maxdisk: st.rootfs?.total };
    } catch {
      /* reîncercăm după expirare */
    }
    this.rootfs.set(node, next);
    return next;
  }

  constructor(hub: PdmHub, private remote: string, name: string) {
    super(hub, `dc-${remote.replace(/[^\w-]/g, "_")}`, name);
  }

  async resources(): Promise<RawResource[]> {
    const r = (await this.hub.list()).find((x) => x.remote === this.remote);
    if (!r) throw new Error("Serverul nu mai există în Datacenter Manager");
    if (r.error) throw new Error(r.error);
    const disks = new Map(await Promise.all(r.resources.filter((x) => x.type === "pve-node" && x.status === "online").map(async (x) => [x.node, await this.nodeDisk(x.node)] as const)));
    return r.resources.flatMap((x): RawResource[] => {
      const type = TYPES[x.type];
      if (!type) return [];
      return [{
        type,
        node: x.node,
        vmid: x.vmid,
        name: x.name,
        storage: x.storage,
        status: x.status,
        template: x.template,
        tags: Array.isArray(x.tags) ? x.tags.join(";") : x.tags,
        cpu: x.cpu,
        maxcpu: x.maxcpu,
        mem: x.mem,
        maxmem: x.maxmem,
        disk: type === "node" ? disks.get(x.node)?.disk : x.disk,
        maxdisk: type === "node" ? disks.get(x.node)?.maxdisk : x.maxdisk,
        uptime: x.uptime,
      }];
    });
  }

  async tasks(): Promise<RawTask[]> {
    if (Date.now() - this.taskCache.at > TASKS_TTL) {
      this.taskCache = { at: Date.now(), data: await this.hub.get<RawTask[]>(`/pve/remotes/${encodeURIComponent(this.remote)}/tasks`) };
    }
    return this.taskCache.data.map((t) => ({ ...t })); // monitorul sortează lista: nu modificăm cache-ul
  }

  async taskLog(_node: string, upid: string): Promise<string[]> {
    try {
      const id = encodeURIComponent(`pve:${this.remote}!${upid}`);
      const lines = await this.hub.get<Array<{ t: string }>>(`/pve/remotes/${encodeURIComponent(this.remote)}/tasks/${id}/log`);
      return lines.map((l) => l.t).filter(Boolean).slice(-10);
    } catch {
      return [];
    }
  }
}
