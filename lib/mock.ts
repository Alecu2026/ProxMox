import "server-only";
import type { ExecResult, PowerAction } from "./maintenance";
import { MAINTENANCE_BY_KEY } from "./maintenance";
import type { DataSource, FsResult, RawResource, RawTask } from "./sources";

/**
 * Sursă DEMO — se folosește când nu e configurat PROXMOX_SERVERS.
 * Simulează două servere Proxmox cu mașini care consumă resurse, un disc care se umple (75/85/95%),
 * o mașină care „cade”, un agent care nu răspunde, un task eșuat și un server care devine inaccesibil.
 */
const GB = 1024 ** 3;
const T0 = Date.now();
const el = () => (Date.now() - T0) / 1000;
const wave = (period: number, phase = 0) => (Math.sin((el() / period) * Math.PI * 2 + phase) + 1) / 2;
const noise = (seed: number) => {
  const x = Math.sin(Math.floor(el() / 3) * 12.9898 + seed * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

interface G {
  node: string;
  vmid: number;
  name: string;
  type: "qemu" | "lxc";
  cpus: number;
  maxmem: number;
  cpu: (n: number) => number; // 0..1
  memPct: (n: number) => number; // 0..1
  fs: Array<{ mp: string; total: number; pct: () => number }>;
  state?: () => "running" | "stopped";
  agent?: () => "ok" | "not-responding";
  rate: number;
  tags?: string;
  /** VM fără QEMU guest agent activat (demo pentru „agent dezactivat”) */
  noAgent?: boolean;
}

// stare modificată de utilizator în demo (pornire/oprire/curățare) — peste scenariul automat
const ovr = new Map<number, "running" | "stopped">();
const startedAt = new Map<number, number>();
const freed = new Map<number, number>(); // puncte procentuale eliberate prin „curățare”
const extraTasks: RawTask[] = [];
const agentOn = new Set<number>(); // VM-uri la care utilizatorul a activat agentul în demo
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const flat = (v: number) => () => v;
const guests = (sid: string): G[] => {
  if (sid === "demo-1")
    return [
      { node: "pve1", vmid: 100, name: "web-prod", type: "qemu", cpus: 4, maxmem: 8 * GB, cpu: (n) => 0.25 + wave(40) * 0.3 + n * 0.1, memPct: (n) => 0.55 + wave(90) * 0.1 + n * 0.02, fs: [{ mp: "/", total: 60 * GB, pct: flat(48) }], rate: 400_000, tags: "prod;web" },
      {
        node: "pve1", vmid: 101, name: "db-prod", type: "qemu", cpus: 8, maxmem: 32 * GB,
        cpu: (n) => 0.35 + wave(25, 1) * 0.3 + n * 0.1, memPct: (n) => 0.78 + wave(120) * 0.06 + n * 0.02,
        fs: [
          { mp: "/", total: 40 * GB, pct: flat(41) },
          { mp: "/var/lib/mysql", total: 300 * GB, pct: () => 72 + (el() % 300) / 11 }, // 75% la ~33s, 85% la ~143s, 95% la ~253s
        ],
        rate: 900_000, tags: "prod;db",
      },
      { node: "pve1", vmid: 102, name: "mail-server", type: "qemu", cpus: 2, maxmem: 4 * GB, cpu: (n) => 0.08 + wave(60, 2) * 0.1 + n * 0.05, memPct: (n) => 0.6 + n * 0.03, fs: [{ mp: "/", total: 100 * GB, pct: () => 72 + (el() % 900) / 45 }], rate: 120_000, tags: "mail" },
      { node: "pve1", vmid: 103, name: "nginx-proxy", type: "lxc", cpus: 2, maxmem: 2 * GB, cpu: (n) => 0.05 + wave(30) * 0.08 + n * 0.03, memPct: (n) => 0.3 + n * 0.02, fs: [{ mp: "/", total: 16 * GB, pct: flat(33) }], rate: 800_000 },
      { node: "pve1", vmid: 104, name: "backup-srv", type: "qemu", cpus: 2, maxmem: 4 * GB, cpu: (n) => 0.12 + wave(70, 3) * 0.2 + n * 0.05, memPct: (n) => 0.45 + n * 0.02, fs: [{ mp: "/", total: 20 * GB, pct: flat(30) }, { mp: "/backups", total: 2000 * GB, pct: flat(62) }], agent: () => (el() % 360 >= 150 && el() % 360 < 300 ? "not-responding" : "ok"), rate: 300_000 },
      { node: "pve2", vmid: 110, name: "app-1", type: "qemu", cpus: 4, maxmem: 8 * GB, cpu: (n) => 0.3 + wave(35, 4) * 0.25 + n * 0.1, memPct: (n) => 0.5 + wave(100) * 0.1 + n * 0.02, fs: [{ mp: "/", total: 50 * GB, pct: flat(52) }], rate: 500_000 },
      { node: "pve2", vmid: 111, name: "app-2", type: "qemu", cpus: 4, maxmem: 8 * GB, cpu: (n) => 0.28 + wave(33, 5) * 0.25 + n * 0.1, memPct: (n) => 0.52 + n * 0.03, fs: [{ mp: "/", total: 50 * GB, pct: flat(50) }], state: () => (el() % 240 >= 100 && el() % 240 < 140 ? "stopped" : "running"), rate: 480_000 },
      { node: "pve2", vmid: 112, name: "grafana", type: "lxc", cpus: 1, maxmem: 2 * GB, cpu: (n) => 0.04 + n * 0.03, memPct: (n) => 0.4 + n * 0.02, fs: [{ mp: "/", total: 8 * GB, pct: flat(61) }], rate: 60_000 },
      { node: "pve1", vmid: 105, name: "legacy-app", type: "qemu", cpus: 2, maxmem: 4 * GB, cpu: (n) => 0.1 + n * 0.05, memPct: (n) => 0.42 + n * 0.02, fs: [{ mp: "/", total: 30 * GB, pct: flat(44) }], rate: 90_000, noAgent: true },
      { node: "pve2", vmid: 113, name: "old-test", type: "qemu", cpus: 1, maxmem: 2 * GB, cpu: flat(0), memPct: flat(0), fs: [], state: () => "stopped", rate: 0 },
    ];
  return [
    { node: "pve3", vmid: 200, name: "gitlab", type: "qemu", cpus: 8, maxmem: 16 * GB, cpu: (n) => 0.3 + (wave(180) > 0.85 ? 0.62 : 0) + n * 0.1, memPct: (n) => 0.7 + wave(200) * 0.1 + n * 0.02, fs: [{ mp: "/", total: 200 * GB, pct: flat(58) }], rate: 700_000, tags: "dev" },
    { node: "pve3", vmid: 201, name: "nextcloud", type: "qemu", cpus: 4, maxmem: 8 * GB, cpu: (n) => 0.1 + wave(50) * 0.12 + n * 0.05, memPct: (n) => 0.48 + n * 0.02, fs: [{ mp: "/", total: 30 * GB, pct: flat(37) }, { mp: "/data", total: 1000 * GB, pct: flat(81) }], rate: 350_000 },
    { node: "pve3", vmid: 202, name: "dns-lxc", type: "lxc", cpus: 1, maxmem: 512 * 1024 ** 2, cpu: (n) => 0.02 + n * 0.02, memPct: (n) => 0.25 + n * 0.02, fs: [{ mp: "/", total: 4 * GB, pct: flat(28) }], rate: 20_000 },
  ];
};

const serversNodes: Record<string, string[]> = { "demo-1": ["pve1", "pve2"], "demo-2": ["pve3"] };

export class MockSource implements DataSource {
  url: string;
  kind = "demo" as const;
  actions = true; // în demo acțiunile sunt simulate
  constructor(public id: string, public name: string) {
    this.url = `demo://${id}`;
  }

  private down() {
    return this.id === "demo-2" && el() % 420 >= 200 && el() % 420 < 250;
  }
  private check() {
    if (this.down()) throw new Error("ECONNREFUSED: conexiune refuzată (simulare demo)");
  }

  async resources(): Promise<RawResource[]> {
    this.check();
    const out: RawResource[] = [];
    const gs = guests(this.id);
    const t = el();
    for (const node of serversNodes[this.id]) {
      const onNode = gs.filter((g) => g.node === node && (g.state?.() ?? "running") === "running");
      const cpu = Math.min(0.97, onNode.reduce((a, g) => a + g.cpu(noise(g.vmid)) * g.cpus, 0) / 16 + 0.05);
      out.push({ type: "node", node, name: node, status: "online", cpu, maxcpu: 16, mem: 40 * GB * (0.45 + wave(300) * 0.15), maxmem: 64 * GB, disk: 38 * GB, maxdisk: 100 * GB, uptime: 86400 * 12 + t });
      out.push({ type: "storage", node, storage: "local-lvm", status: "available", disk: (node === "pve1" ? 0.7 + (t % 1800) / 1800 * 0.27 : 0.5) * 1000 * GB, maxdisk: 1000 * GB });
    }
    for (const g of gs) {
      const state = ovr.get(g.vmid) ?? g.state?.() ?? "running";
      const run = state === "running";
      const n = noise(g.vmid);
      const stoppedAt = g.vmid === 111 ? t - (t % 240 < 100 ? (t % 240) + 100 : (t % 240) - 140) : 0;
      out.push({
        type: g.type, node: g.node, vmid: g.vmid, name: g.name, status: state, tags: g.tags, template: 0,
        cpu: run ? Math.max(0.001, Math.min(1, g.cpu(n))) : 0, maxcpu: g.cpus,
        mem: run ? g.maxmem * Math.min(0.995, g.memPct(n)) : 0, maxmem: g.maxmem,
        disk: g.type === "lxc" && g.fs[0] ? (g.fs[0].total * Math.max(3, g.fs[0].pct() - (freed.get(g.vmid) ?? 0))) / 100 : 0,
        maxdisk: g.fs[0]?.total ?? 10 * GB,
        uptime: run ? Math.floor(startedAt.has(g.vmid) ? t - startedAt.get(g.vmid)! : g.vmid === 111 ? t - stoppedAt : 86400 * 3 + t) : 0,
        netin: Math.floor(g.rate * (t + 10 * Math.sin(t / 15))), netout: Math.floor(g.rate * 0.6 * (t + 8 * Math.sin(t / 11 + g.vmid))),
        diskread: Math.floor(g.rate * 0.3 * (t + 12 * Math.sin(t / 17))), diskwrite: Math.floor(g.rate * 0.2 * (t + 9 * Math.sin(t / 13))),
      });
    }
    return out;
  }

  async tasks(): Promise<RawTask[]> {
    this.check();
    const now = Math.floor(Date.now() / 1000);
    const out: RawTask[] = [];
    if (this.id === "demo-1") {
      const cycle = Math.floor(el() / 300);
      for (let c = Math.max(0, cycle - 2); c <= cycle; c++) {
        const startS = Math.floor(T0 / 1000) + c * 300 + 60;
        if (startS + 20 > now) continue;
        out.push({ upid: `UPID:pve1:demo:backup-${c}:vzdump:104:root@pam:`, node: "pve1", type: "vzdump", id: "104", user: "root@pam", status: c % 2 === 0 ? "job errors" : "OK", starttime: startS, endtime: startS + 20 });
      }
      const rs = Math.floor(el() / 240);
      const startS = Math.floor(T0 / 1000) + rs * 240 + 140;
      if (startS + 5 <= now) out.push({ upid: `UPID:pve2:demo:start-${rs}:qmstart:111:root@pam:`, node: "pve2", type: "qmstart", id: "111", user: "root@pam", status: "OK", starttime: startS, endtime: startS + 5 });
    }
    for (const t of extraTasks) if (t.upid.includes(`:${this.id}:`)) out.push(t);
    return out;
  }

  async fsinfo(_node: string, vmid: number): Promise<FsResult> {
    this.check();
    const g = guests(this.id).find((x) => x.vmid === vmid);
    if (!g || g.type !== "qemu" || (g.noAgent && !agentOn.has(vmid))) return { agent: "disabled", filesystems: [] };
    if ((g.agent?.() ?? "ok") === "not-responding") return { agent: "not-responding", filesystems: [] };
    return { agent: "ok", filesystems: g.fs.map((f) => ({ mountpoint: f.mp, type: "ext4", total: f.total, used: (f.total * Math.max(3, f.pct() - (freed.get(vmid) ?? 0))) / 100 })) };
  }

  async taskLog(_node: string, upid: string): Promise<string[]> {
    if (upid.includes("vzdump")) return ["INFO: starting new backup job", "INFO: creating vzdump archive", "ERROR: Backup of VM 104 failed - storage 'backup-nfs' is not online", "INFO: Backup job finished with errors", "TASK ERROR: job errors"];
    return [];
  }

  private find(node: string, vmid: number) {
    const g = guests(this.id).find((x) => x.vmid === vmid && x.node === node);
    if (!g) throw new Error(`Mașina ${vmid} nu există pe nodul ${node}`);
    return g;
  }

  async setConfig(node: string, vmid: number, params: Record<string, string>): Promise<void> {
    this.check();
    this.find(node, vmid);
    await sleep(300);
    if (params.agent) agentOn.add(vmid);
  }

  async power(node: string, vmid: number, type: "qemu" | "lxc", action: PowerAction): Promise<{ upid?: string }> {
    this.check();
    const g = this.find(node, vmid);
    await sleep(400);
    const now = Math.floor(Date.now() / 1000);
    const isQ = type === "qemu";
    const ttype = { start: isQ ? "qmstart" : "vzstart", shutdown: isQ ? "qmshutdown" : "vzshutdown", stop: isQ ? "qmstop" : "vzstop", reboot: isQ ? "qmreboot" : "vzreboot" }[action];
    const upid = `UPID:${node}:${this.id}:${Date.now().toString(16)}:${ttype}:${vmid}:dashboard@pve:`;
    const task = (): RawTask => ({ upid, node, type: ttype, id: String(vmid), user: "dashboard@pve", status: "OK", starttime: now, endtime: Math.floor(Date.now() / 1000) });
    const up = () => {
      ovr.set(vmid, "running");
      startedAt.set(vmid, el());
    };
    if (action === "start") {
      if ((ovr.get(vmid) ?? g.state?.() ?? "running") === "running") throw new Error("Mașina rulează deja");
      up();
      extraTasks.push(task());
    } else if (action === "reboot") {
      ovr.set(vmid, "stopped");
      extraTasks.push(task());
      setTimeout(up, 4000).unref?.();
    } else {
      ovr.set(vmid, "stopped");
      extraTasks.push(task());
    }
    if (extraTasks.length > 50) extraTasks.splice(0, extraTasks.length - 50);
    return { upid };
  }

  async exec(node: string, vmid: number, command: string): Promise<ExecResult> {
    this.check();
    const g = this.find(node, vmid);
    const t0 = Date.now();
    if ((ovr.get(vmid) ?? g.state?.() ?? "running") !== "running") throw new Error("VM-ul este oprit");
    if ((g.agent?.() ?? "ok") === "not-responding") throw new Error("QEMU guest agent is not running");
    await sleep(900);
    const key = [...MAINTENANCE_BY_KEY.values()].find((m) => m.command === command)?.key;
    const free = (pts: number) => freed.set(vmid, (freed.get(vmid) ?? 0) + pts);
    let stdout = "";
    const NL = String.fromCharCode(10);
    const TAB = String.fromCharCode(9);
    const lines = (...l: string[]) => l.join(NL);
    switch (key) {
      case "df":
        stdout = lines(
          "Filesystem     Type  Size  Used Avail Use% Mounted on",
          ...g.fs.map((f) => {
            const p = Math.max(3, f.pct() - (freed.get(vmid) ?? 0));
            const gb = f.total / GB;
            return `/dev/sdX        ext4  ${gb.toFixed(0)}G  ${((gb * p) / 100).toFixed(0)}G  ${((gb * (100 - p)) / 100).toFixed(0)}G  ${p.toFixed(0)}% ${f.mp}`;
          }),
        );
        break;
      case "du-top":
        stdout = lines(
          ["38G", "/"].join(TAB), ["24G", "/var"].join(TAB), ["19G", "/var/lib"].join(TAB), ["17G", "/var/lib/mysql"].join(TAB),
          ["9.1G", "/var/log"].join(TAB), ["8.7G", "/var/log/journal"].join(TAB), ["4.2G", "/usr"].join(TAB), ["1.3G", "/home"].join(TAB),
          ["620M", "/opt"].join(TAB), "(demo)",
        );
        break;
      case "journal-vacuum":
        free(6);
        stdout = lines("Deleted archived journal /var/log/journal/.../system@0000.journal (112.0M).", "Vacuuming done, freed 1.4G of archived journals from /var/log/journal.");
        break;
      case "old-logs":
        free(3);
        stdout = lines("/var/log/syslog.2.gz", "/var/log/syslog.3.gz", "/var/log/auth.log.1", "/var/log/nginx/access.log.4.gz");
        break;
      case "logrotate":
        free(2);
        stdout = "";
        break;
      case "apt-clean":
        free(1);
        stdout = "cache apt golit";
        break;
      case "tmp-clean":
        free(1);
        stdout = lines("/tmp/old-upload.bin", "/tmp/core.1234");
        break;
      case "failed-services":
        stdout = lines("  UNIT                   LOAD   ACTIVE SUB    DESCRIPTION", "● backup-agent.service  loaded failed failed Backup agent", "", "1 loaded units listed.");
        break;
      case "recent-errors":
        stdout = lines("nov 20 12:41:07 " + g.name + " kernel: EXT4-fs warning (device sda1): ext4_dx_add_entry: Directory index full!", "nov 20 12:44:52 " + g.name + " backup-agent[981]: cannot reach backup server 10.0.0.7:443: connection timed out", "nov 20 12:45:10 " + g.name + " systemd[1]: backup-agent.service: Failed with result 'exit-code'.");
        break;
      case "prev-boot-errors":
        stdout = lines("-- No entries --", "(demo: jurnalul anterior nu conține erori)");
        break;
      case "oom-check":
        stdout = "nicio urma de OOM-killer";
        break;
      case "top-cpu":
        stdout = lines("USER       PID %CPU %MEM COMMAND", "mysql      812 61.3 24.1 /usr/sbin/mysqld", "www-data  1544  9.2  2.0 php-fpm: pool www", "root         1  0.1  0.1 /sbin/init");
        break;
      case "top-mem":
        stdout = lines("               total        used        free      shared  buff/cache   available", "Mem:            32Gi        21Gi       1.2Gi       320Mi        10Gi        10Gi", "", "USER       PID %CPU %MEM COMMAND", "mysql      812 61.3 66.1 /usr/sbin/mysqld");
        break;
      case "big-files":
        stdout = lines("-rw-r----- 1 mysql mysql 9.8G nov 20 12:10 /var/lib/mysql/ibdata1", "-rw-r--r-- 1 root  root  2.1G nov 18 03:00 /var/log/journal/system.journal");
        break;
      case "inodes":
        stdout = lines("Filesystem     Type   Inodes IUsed   IFree IUse% Mounted on", "/dev/sda1      ext4     2.6M  482K    2.1M   19% /");
        break;
      case "uptime":
        stdout = lines(" 13:02:11 up 3 days,  4:11,  1 user,  load average: 2.31, 1.98, 1.70", String(g.cpus));
        break;
      case "apt-autoremove":
        free(2);
        stdout = lines("The following packages will be REMOVED:", "  linux-image-5.15.0-91-generic linux-headers-5.15.0-91", "0 upgraded, 0 newly installed, 4 to remove.");
        break;
      case "docker-prune":
        free(4);
        stdout = lines("Deleted Images:", "deleted: sha256:9f1c...", "Total reclaimed space: 3.2GB");
        break;
      default:
        stdout = `(demo) comandă executată: ${command.slice(0, 200)}`;
    }
    return { exitcode: 0, stdout, stderr: "", truncated: false, durationMs: Date.now() - t0 };
  }
}
