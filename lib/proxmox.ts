import "server-only";
import http from "node:http";
import https from "node:https";
import type { ExecResult, PowerAction } from "./maintenance";
import type { DataSource, FsResult, RawFs, RawResource, RawTask } from "./sources";

export interface PveServerConfig {
  id: string;
  name: string;
  url: string; // ex: https://192.168.1.10:8006
  tokenId: string; // user@realm!token
  tokenSecret: string;
  insecureTls?: boolean; // certificat self-signed (implicit la Proxmox)
  /** permite pornire/oprire și comenzi în VM (necesită token cu drepturi de scriere, ex. PVEVMAdmin). Implicit: false (doar citire). */
  allowActions?: boolean;
}

/** PROXMOX_SERVERS='[{"name":"pve1","url":"https://10.0.0.5:8006","tokenId":"monitor@pve!dash","tokenSecret":"...","insecureTls":true}]' */
export function loadServerConfigs(): { servers: PveServerConfig[]; error: string | null } {
  const raw = process.env.PROXMOX_SERVERS?.trim();
  if (!raw) return { servers: [], error: null };
  try {
    const arr = JSON.parse(raw) as Partial<PveServerConfig>[];
    if (!Array.isArray(arr)) throw new Error("trebuie să fie o listă JSON: [ {...}, {...} ]");
    const servers = arr
      .filter((s) => s.url && s.tokenId && s.tokenSecret)
      .map((s, i) => ({
        id: (s.id ?? s.name ?? `pve${i + 1}`).toString().replace(/[^\w-]/g, "_"),
        name: s.name ?? `pve${i + 1}`,
        url: s.url!.replace(/\/+$/, ""),
        tokenId: s.tokenId!,
        tokenSecret: s.tokenSecret!,
        insecureTls: s.insecureTls ?? true,
        allowActions: s.allowActions === true,
      }));
    if (!servers.length) return { servers, error: "PROXMOX_SERVERS nu conține niciun server complet (sunt necesare url, tokenId și tokenSecret)." };
    return { servers, error: null };
  } catch (e) {
    const error = `PROXMOX_SERVERS nu e valid: ${(e as Error).message}`;
    console.error("[pvmon]", error);
    return { servers: [], error };
  }
}

export class PveError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export class PveSource implements DataSource {
  id: string;
  name: string;
  url: string;
  kind = "proxmox" as const;
  actions: boolean;
  private agent: http.Agent;
  constructor(private cfg: PveServerConfig) {
    this.id = cfg.id;
    this.name = cfg.name;
    this.url = cfg.url;
    this.actions = cfg.allowActions === true;
    const isHttps = cfg.url.startsWith("https");
    this.agent = isHttps
      ? new https.Agent({ keepAlive: true, rejectUnauthorized: !cfg.insecureTls, maxSockets: 12 })
      : new http.Agent({ keepAlive: true, maxSockets: 12 });
  }

  private get<T>(path: string, timeoutMs = 8000): Promise<T> {
    return this.request<T>("GET", path, undefined, timeoutMs);
  }

  /** form: parametri application/x-www-form-urlencoded; o valoare de tip array se trimite ca parametru repetat (cum cere Proxmox). */
  private request<T>(method: "GET" | "POST" | "PUT", path: string, form?: Record<string, string | string[]>, timeoutMs = 8000): Promise<T> {
    const u = new URL(`${this.cfg.url}/api2/json${path}`);
    const lib = u.protocol === "https:" ? https : http;
    let body: string | undefined;
    if (form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
      body = p.toString();
    }
    return new Promise<T>((resolve, reject) => {
      const req = lib.request(
        u,
        {
          method,
          agent: this.agent,
          headers: {
            Authorization: `PVEAPIToken=${this.cfg.tokenId}=${this.cfg.tokenSecret}`,
            Accept: "application/json",
            ...(body !== undefined ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) } : {}),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 0) >= 400) {
              let msg = res.statusMessage || `HTTP ${res.statusCode}`;
              try {
                const j = JSON.parse(text);
                if (j?.message) msg = String(j.message).trim();
                else if (j?.errors) msg = JSON.stringify(j.errors);
              } catch {}
              return reject(new PveError(msg, res.statusCode));
            }
            try {
              resolve((JSON.parse(text) as { data: T }).data);
            } catch {
              reject(new PveError("Răspuns invalid de la Proxmox"));
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(new PveError(`Timeout după ${timeoutMs}ms`)));
      req.on("error", (e) => reject(e instanceof PveError ? e : new PveError((e as NodeJS.ErrnoException).code ? `${(e as NodeJS.ErrnoException).code}: ${e.message}` : e.message)));
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  resources() {
    return this.get<RawResource[]>("/cluster/resources");
  }
  tasks() {
    return this.get<RawTask[]>("/cluster/tasks");
  }

  async fsinfo(node: string, vmid: number): Promise<FsResult> {
    try {
      const r = await this.get<{ result?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(
        `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/get-fsinfo`,
        6000,
      );
      const list = Array.isArray(r) ? r : (r?.result ?? []);
      const filesystems: RawFs[] = list
        .map((f) => ({
          mountpoint: String(f["mountpoint"] ?? f["name"] ?? "?"),
          type: f["type"] ? String(f["type"]) : undefined,
          used: Number(f["used-bytes"] ?? 0),
          total: Number(f["total-bytes"] ?? 0),
        }))
        .filter((f) => f.total > 0 && !/^(squashfs|iso9660|udf|cdfs|tmpfs|devtmpfs)$/i.test(f.type ?? "") && !f.mountpoint.startsWith("/snap/"));
      return { agent: "ok", filesystems };
    } catch (e) {
      const msg = String((e as Error).message);
      if (/not configured|no qemu guest agent|agent is not enabled/i.test(msg)) return { agent: "disabled", filesystems: [] };
      return { agent: "not-responding", filesystems: [] };
    }
  }

  async taskLog(node: string, upid: string): Promise<string[]> {
    try {
      const lines = await this.get<Array<{ n: number; t: string }>>(
        `/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/log?limit=300`,
        6000,
      );
      return lines.map((l) => l.t).filter(Boolean).slice(-10);
    } catch {
      return [];
    }
  }

  async power(node: string, vmid: number, type: "qemu" | "lxc", action: PowerAction): Promise<{ upid?: string }> {
    const upid = await this.request<string>("POST", `/nodes/${encodeURIComponent(node)}/${type}/${vmid}/status/${action}`, {}, 15000);
    return { upid: typeof upid === "string" ? upid : undefined };
  }

  async setConfig(node: string, vmid: number, params: Record<string, string>): Promise<void> {
    await this.request<unknown>("PUT", `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/config`, params, 15000);
  }

  async exec(node: string, vmid: number, command: string, timeoutSec: number): Promise<ExecResult> {
    const base = `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent`;
    const t0 = Date.now();
    // Windows sau Linux? (pentru shell-ul potrivit)
    let windows = false;
    try {
      const os = await this.get<{ result?: { id?: string } }>(`${base}/get-osinfo`, 6000);
      windows = /mswindows/i.test(os?.result?.id ?? "");
    } catch {
      /* presupunem Linux */
    }
    const argv = windows ? ["cmd.exe", "/c", command] : ["/bin/sh", "-c", command];
    const started = await this.request<{ pid: number }>("POST", `${base}/exec`, { command: argv }, 15000);
    const pid = started?.pid;
    if (pid == null) throw new PveError("Proxmox nu a întors un pid pentru comandă");
    const deadline = t0 + timeoutSec * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await this.get<Record<string, unknown>>(`${base}/exec-status?pid=${pid}`, 8000);
      if (st && Number(st["exited"]) === 1) {
        return {
          exitcode: st["exitcode"] == null ? null : Number(st["exitcode"]),
          stdout: String(st["out-data"] ?? ""),
          stderr: String(st["err-data"] ?? ""),
          truncated: Boolean(st["out-truncated"]) || Boolean(st["err-truncated"]),
          durationMs: Date.now() - t0,
        };
      }
    }
    return { exitcode: null, stdout: "", stderr: `Comanda nu s-a terminat în ${timeoutSec}s (încă rulează în VM, pid ${pid}).`, truncated: false, durationMs: Date.now() - t0 };
  }
}
