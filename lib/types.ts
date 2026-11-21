// Tipuri partajate între server și client (fără importuri Node aici).

export type Severity = "info" | "warning" | "error" | "critical";
export const SEV_RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2, critical: 3 };

export type EntityKind = "qemu" | "lxc" | "node" | "storage" | "server";
export type PowerState = "running" | "stopped" | "unknown" | "missing" | "online" | "offline";
export type AgentState = "ok" | "not-responding" | "disabled" | "n/a";

export interface FsInfo {
  mountpoint: string;
  type?: string;
  used: number;
  total: number;
  pct: number;
}

export interface LastError {
  ts: number;
  message: string;
  severity: Severity;
}

export interface Entity {
  id: string;
  kind: EntityKind;
  serverId: string;
  serverName: string;
  node: string;
  vmid?: number;
  name: string;
  status: PowerState;
  tags?: string[];
  cpu: number | null; // %
  cpus?: number;
  memUsed: number | null;
  memTotal: number | null;
  memPct: number | null;
  diskUsed: number | null;
  diskTotal: number | null;
  diskPct: number | null; // cel mai plin filesystem
  netInRate: number | null; // B/s
  netOutRate: number | null;
  diskReadRate: number | null;
  diskWriteRate: number | null;
  uptime: number | null; // secunde
  agent: AgentState;
  fsCount: number;
  latencyMs?: number;
  lastRead: number; // ultima citire reușită
  lastStateChange: number | null;
  lastError: LastError | null;
  severity: Severity | null; // cea mai gravă alertă activă nerecunoscută
  activeAlerts: number;
  /** de unde vin datele: Proxmox (API) sau agentul instalat în mașină */
  source?: "proxmox" | "agent";
  /** acțiune cerută din dashboard și încă în curs (pornire/oprire/repornire/întreținere) */
  pending: { kind: "start" | "shutdown" | "stop" | "reboot" | "exec"; label: string; since: number } | null;
}

export interface EntitySummary extends Entity {
  spark: number[]; // ultimele valori CPU
}

export interface ActiveAlert {
  key: string;
  entityId: string;
  entityName: string;
  entityKind: EntityKind;
  rule: string;
  severity: Severity;
  message: string;
  value?: number;
  firstSeen: number;
  lastSeen: number; // ultima evaluare în care condiția era încă adevărată
  changedAt: number;
  acknowledged: boolean;
}

export interface LogEvent {
  id: number;
  ts: number;
  entityId: string;
  entityName: string;
  type: "alert" | "escalated" | "reduced" | "resolved" | "state" | "task" | "system";
  severity: Severity;
  rule: string;
  message: string;
  detail?: string;
  value?: number;
}

export interface Incident {
  id: string;
  key?: string;
  entityId: string;
  entityName: string;
  rule: string;
  severity: Severity;
  message: string;
  detail?: string;
  firstSeen: number;
  lastSeen: number;
  occurrences: number;
  resolvedAt: number | null;
  acknowledged: boolean;
  acknowledgedAt: number | null;
  source: "auto" | "manual";
}

export interface Thresholds {
  warning: number;
  error: number;
  critical: number;
}

export interface Settings {
  disk: Thresholds;
  mem: Thresholds;
  cpu: Thresholds;
  cpuSustain: number; // câte citiri consecutive peste prag înainte de alertă
  hysteresis: number; // puncte procentuale sub prag pentru a coborî nivelul
}

export const DEFAULT_SETTINGS: Settings = {
  disk: { warning: 75, error: 85, critical: 95 },
  mem: { warning: 85, error: 92, critical: 97 },
  cpu: { warning: 85, error: 95, critical: 99 },
  cpuSustain: 3,
  hysteresis: 2,
};

export interface ServerStatus {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  lastOk: number | null;
  lastAttempt: number | null;
  lastError: string | null;
  latencyMs: number | null;
  consecutiveFails: number;
  nodes: number;
  guests: number;
  /** acțiunile de control sunt permise pe acest server */
  actions: boolean;
  kind: "proxmox" | "agent" | "demo";
}

export interface StateResponse {
  now: number;
  rev: number;
  mode: "live" | "demo";
  pollIntervalMs: number;
  lastPollAt: number | null;
  servers: ServerStatus[];
  entities: EntitySummary[];
  alerts: ActiveAlert[];
  recentEvents: LogEvent[];
  latestSeq: number;
  openIncidents: number;
  settings: Settings;
  persistence: "ok" | "degraded" | "off";
  configError: string | null;
}

export interface History {
  t: number[];
  cpu: (number | null)[];
  mem: (number | null)[];
  disk: (number | null)[];
  netIn: (number | null)[];
  netOut: (number | null)[];
  diskRead: (number | null)[];
  diskWrite: (number | null)[];
}

export interface TaskInfo {
  upid: string;
  type: string;
  user: string;
  status: string;
  start: number;
  end: number | null;
}

export interface AgentProc {
  pid: number;
  cpu: number;
  mem: number;
  name: string;
}

/** Date raportate de agentul din mașină (afișate în detalii și folosite la explicarea problemelor). */
export interface AgentInfo {
  version: string;
  hostname: string;
  os: string;
  kernel: string;
  ip: string | null;
  load: [number, number, number] | null;
  cpus: number;
  memAvailable: number | null;
  swapUsed: number | null;
  swapTotal: number | null;
  boot: number | null;
  rebootRequired: boolean;
  customAllowed: boolean;
  failedUnits: string[];
  topCpu: AgentProc[];
  topMem: AgentProc[];
  lastReport: number;
  interval: number;
}

export interface AgentRecord {
  id: number;
  name: string;
  status: "pending" | "online" | "offline";
  lastSeen: number | null;
  version: string | null;
  os: string | null;
  hostname: string | null;
  createdAt: number;
}

export type ProblemCategory = "down" | "stopped" | "recent" | "space" | "performance" | "connectivity" | "backup" | "agent" | "reboot" | "storage";
export type FixRisk = "safe" | "low" | "medium";

/** O soluție care se poate aplica direct din interfață. */
export type Fix =
  | { id: string; kind: "power"; label: string; description: string; risk: FixRisk; action: "start" | "shutdown" | "stop" | "reboot"; disabled?: string }
  | { id: string; kind: "exec"; label: string; description: string; risk: FixRisk; key?: string; arg?: string; command?: string; disabled?: string }
  | { id: string; kind: "config"; label: string; description: string; risk: FixRisk; action: "enable-agent"; disabled?: string }
  | { id: string; kind: "retry"; label: string; description: string; risk: FixRisk }
  | { id: string; kind: "ack"; label: string; description: string; risk: FixRisk; key: string; acknowledged: boolean };

export interface Problem {
  key: string;
  entityId: string;
  entityName: string;
  entityKind: EntityKind;
  serverName: string;
  node: string;
  rule: string;
  category: ProblemCategory;
  /** "info" = informativ (nu e alertă): ex. mașină oprită, agent dezactivat */
  severity: Severity;
  informational: boolean;
  title: string;
  summary: string;
  since: number | null;
  lastSeen: number | null;
  acknowledged: boolean;
  alertKey: string | null;
  /** fapte curente (valori reale) */
  what: string[];
  /** de ce e o problemă (impact) */
  why: string;
  /** ce a creat-o (analiză din datele reale) */
  cause: string[];
  /** cum se rezolvă, pas cu pas */
  steps: string[];
  fixes: Fix[];
  related: LogEvent[];
}

export interface BoardItem {
  entityId: string;
  name: string;
  kind: EntityKind;
  node: string;
  serverName: string;
  since: number | null;
  note: string;
  severity: Severity | null;
  canStart: boolean;
}

export interface StatusBoard {
  down: BoardItem[];
  stopped: BoardItem[];
  recent: BoardItem[];
  reboots: BoardItem[];
}

export interface ProblemsResponse {
  problems: Problem[];
  board: StatusBoard;
  counts: Record<ProblemCategory, number>;
}

export interface DetailResponse {
  entity: Entity;
  agent?: AgentInfo | null;
  filesystems: FsInfo[];
  history: History;
  events: LogEvent[];
  alerts: ActiveAlert[];
  tasks: TaskInfo[];
}
