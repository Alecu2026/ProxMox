import "server-only";
import type { ExecResult, PowerAction } from "./maintenance";
import type { AgentState } from "./types";

export interface RawResource {
  type: "node" | "qemu" | "lxc" | "storage";
  node: string;
  vmid?: number;
  name?: string;
  storage?: string;
  status?: string;
  template?: number | boolean;
  tags?: string;
  cpu?: number; // fracție 0..1
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
  netin?: number;
  netout?: number;
  diskread?: number;
  diskwrite?: number;
}

export interface RawTask {
  upid: string;
  node: string;
  type: string;
  id?: string; // vmid ca string
  user: string;
  status?: string;
  starttime: number; // secunde
  endtime?: number;
}

export interface RawFs {
  mountpoint: string;
  type?: string;
  used: number;
  total: number;
}

export interface FsResult {
  agent: AgentState;
  filesystems: RawFs[];
}

export interface DataSource {
  id: string;
  name: string;
  url: string;
  /** proxmox = API Proxmox, agent = agent instalat în mașină (push), demo = date simulate */
  kind: "proxmox" | "agent" | "demo";
  /** acțiunile de control (pornire/oprire/comenzi) sunt permise pentru acest server */
  actions: boolean;
  resources(): Promise<RawResource[]>;
  tasks(): Promise<RawTask[]>;
  fsinfo(node: string, vmid: number): Promise<FsResult>;
  taskLog(node: string, upid: string): Promise<string[]>;
  /** pornire / oprire / repornire; întoarce UPID-ul task-ului Proxmox */
  power(node: string, vmid: number, type: "qemu" | "lxc", action: PowerAction): Promise<{ upid?: string }>;
  /** modifică configurația unei VM (ex. { agent: "1" }) */
  setConfig(node: string, vmid: number, params: Record<string, string>): Promise<void>;
  /** rulează o comandă shell în VM prin QEMU guest agent (doar qemu) */
  exec(node: string, vmid: number, command: string, timeoutSec: number): Promise<ExecResult>;
}
