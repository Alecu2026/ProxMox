import "server-only";
import { fmtBytes, fmtDuration } from "./format";
import { agentInfoOf, getAgent } from "./agents";
import { fmtEtaHours, forecastDisk } from "./monitor";
import { store } from "./store";
import {
  SEV_RANK,
  type ActiveAlert,
  type AgentInfo,
  type BoardItem,
  type Entity,
  type Fix,
  type LogEvent,
  type Problem,
  type ProblemCategory,
  type ProblemsResponse,
  type Severity,
} from "./types";

/* ───────────────────────────── utilitare ───────────────────────────── */

const ago = (ts: number | null | undefined, now = Date.now()): string => {
  if (!ts) return "necunoscut";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s} secunde`;
  if (s < 3600) return `${Math.round(s / 60)} minute`;
  if (s < 86400) return `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} ore`;
  return `${Math.round(s / 86400)} zile`;
};
const hhmm = (ts: number) => new Date(ts).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" });
const pct = (v: number | null | undefined, d = 0) => (v == null ? "—" : `${v.toFixed(d)}%`);

interface Ctx {
  e: Entity;
  alert: ActiveAlert | null;
  serverActions: boolean;
  now: number;
}

const GUEST = (e: Entity) => e.kind === "qemu" || e.kind === "lxc";

/** Datele raportate de agent (doar pentru mașinile cu agent). */
const agentOf = (e: Entity): AgentInfo | null => {
  if (e.source !== "agent" || e.vmid == null) return null;
  const rt = getAgent(e.vmid);
  return rt ? agentInfoOf(rt) : null;
};
const procLine = (ps: { name: string; cpu: number; mem: number; pid: number }[], what: "cpu" | "mem") =>
  ps.slice(0, 3).map((p) => `${p.name} (PID ${p.pid}) ${(what === "cpu" ? p.cpu : p.mem).toFixed(0)}% ${what === "cpu" ? "CPU" : "RAM"}`).join(", ");

/** Motivul pentru care o comandă în VM nu se poate rula acum (sau null dacă se poate). */
function execBlocked(c: Ctx): string | undefined {
  const rt = store().rt.get(c.e.id);
  if (!c.serverActions) return "Acțiuni dezactivate pe acest server (mod doar citire)";
  if (c.e.kind !== "qemu") return "Comenzile în interior merg doar pe mașini virtuale (nu pe LXC)";
  if (c.e.status !== "running") return c.e.source === "agent" ? "Disponibil doar când mașina trimite date" : "Disponibil doar când mașina rulează";
  if (rt?.agent !== "ok") return c.e.source === "agent" ? "Agentul nu a raportat recent" : "Necesită QEMU guest agent funcțional în VM";
  return undefined;
}
function powerBlocked(c: Ctx, action: "start" | "shutdown" | "stop" | "reboot"): string | undefined {
  if (!c.serverActions) return "Acțiuni dezactivate pe acest server (mod doar citire)";
  if (c.e.status === "unknown" || c.e.status === "missing") return "Starea mașinii nu e cunoscută acum";
  if (c.e.pending) return "O altă acțiune e în curs";
  if (action === "start" && c.e.source === "agent") return "Nu se poate porni prin agent: pornește mașina din hipervizor (Proxmox etc.) sau fizic";
  if (action === "start" && c.e.status !== "stopped") return "Mașina nu este oprită";
  if (action !== "start" && c.e.status !== "running") return "Mașina nu rulează";
  return undefined;
}

const fx = {
  start: (c: Ctx): Fix => ({ id: "start", kind: "power", action: "start", label: "Pornește mașina", description: "Trimite comanda de pornire prin Proxmox.", risk: "safe", disabled: powerBlocked(c, "start") }),
  reboot: (c: Ctx): Fix => ({ id: "reboot", kind: "power", action: "reboot", label: "Repornește (curat)", description: "Repornește sistemul de operare din VM. Serviciile sunt indisponibile câteva zeci de secunde.", risk: "medium", disabled: powerBlocked(c, "reboot") }),
  shutdown: (c: Ctx): Fix => ({ id: "shutdown", kind: "power", action: "shutdown", label: "Oprește (curat)", description: "Închide mașina ordonat, ca să nu o lași în buclă de cădere cât investighezi.", risk: "medium", disabled: powerBlocked(c, "shutdown") }),
  exec: (c: Ctx, key: string, label: string, description: string, risk: Fix["risk"] = "safe", arg?: string): Fix => ({ id: arg ? `${key}:${arg}` : key, kind: "exec", key, arg, label, description, risk, disabled: execBlocked(c) }),
  retry: (label = "Reverifică acum", description = "Face o citire nouă imediat, ca să vezi dacă problema persistă."): Fix => ({ id: "retry", kind: "retry", label, description, risk: "safe" }),
  ack: (c: Ctx): Fix | null =>
    c.alert ? { id: "ack", kind: "ack", key: c.alert.key, acknowledged: c.alert.acknowledged, label: c.alert.acknowledged ? "Reactivează alerta" : "Recunoaște (am văzut)", description: "Nu mai sună și nu mai numără ca nouă; alerta rămâne vizibilă până se rezolvă.", risk: "safe" } : null,
};

const compact = <T>(xs: (T | null | undefined | false)[]): T[] => xs.filter(Boolean) as T[];

/* ───────────────────────────── context despre nod / vecini ───────────────────────────── */

function neighbours(e: Entity) {
  const s = store();
  const all = [...s.entities.values()];
  const sameNode = all.filter((x) => x.serverId === e.serverId && x.node === e.node && GUEST(x) && x.id !== e.id);
  const node = s.entities.get(`${e.serverId}:node:${e.node}`);
  const storages = all.filter((x) => x.kind === "storage" && x.serverId === e.serverId && x.node === e.node);
  return { sameNode, node, storages };
}

function downNeighbours(e: Entity): Entity[] {
  const s = store();
  return neighbours(e).sameNode.filter((x) => s.alerts.has(`${x.id}|down`));
}

/* ───────────────────────────── constructori per tip de problemă ───────────────────────────── */

type Body = Pick<Problem, "title" | "category" | "what" | "why" | "cause" | "steps" | "fixes">;

function down(c: Ctx): Body {
  if (c.e.source === "agent") return downAgent(c);
  const { e, now } = c;
  const s = store();
  const m = s.meta.get(e.id);
  const { node, storages } = neighbours(e);
  const cause: string[] = [];
  const since = m?.downSince ?? e.lastStateChange;
  cause.push(`S-a oprit la ${since ? new Date(since).toLocaleString("ro-RO") : "o oră necunoscută"} (acum ${ago(since, now)}), fără ca Proxmox sau dashboard-ul să fi primit o comandă de oprire.`);
  const dn = downNeighbours(e);
  if (dn.length)
    cause.push(`Pe același nod (${e.node}) au căzut și alte ${dn.length} mașini (${dn.map((x) => x.name).join(", ")}). Probabil problema e la nivel de nod (memorie, stocare, alimentare), nu a acestei VM.`);
  if (node && node.memPct != null && node.memPct >= 90)
    cause.push(`Nodul ${e.node} are RAM la ${pct(node.memPct)}. Când gazda rămâne fără memorie, kernelul (OOM-killer) poate opri procesul QEMU al unei VM — exact ce arată o „cădere” fără urme în VM.`);
  const full = storages.filter((x) => (x.diskPct ?? 0) >= 95);
  if (full.length) cause.push(`Storage-ul ${full.map((x) => `${x.name} (${pct(x.diskPct)})`).join(", ")} de pe nod este aproape plin; fără spațiu, o VM nu mai poate scrie și poate fi oprită sau suspendată.`);
  const restarts = (m?.restarts ?? []).filter((t) => t > now - 24 * 3600_000).length;
  if (restarts > 1) cause.push(`A căzut/repornit de ${restarts} ori în ultimele 24 de ore — nu e un incident izolat.`);
  const failedTasks = s.events.filter((ev) => ev.entityId === e.id && ev.type === "task" && SEV_RANK[ev.severity] >= SEV_RANK.warning && since && ev.ts > since - 30 * 60_000);
  if (failedTasks.length) cause.push(`Un task Proxmox a eșuat chiar înainte de cădere: ${failedTasks[failedTasks.length - 1].message}.`);
  if (cause.length === 1)
    cause.push("Datele din Proxmox nu arată o cauză clară. Cauze frecvente: kernel panic sau blocaj în VM, memorie epuizată pe gazdă, o defecțiune de stocare sau oprire de către un alt administrator.");
  return {
    title: "Mașina a căzut (oprită neașteptat)",
    category: "down",
    what: [`„${e.name}” (${e.kind === "lxc" ? "container" : "VM"} #${e.vmid}) este oprită de ${ago(since, now)}.`, `Nod ${e.node}: ${node ? (node.status === "online" ? "online" : "OFFLINE") : "necunoscut"}.`],
    why: "Serviciile care rulează în această mașină sunt indisponibile acum. Oprirea nu a fost cerută de tine, deci e o defecțiune sau o intervenție externă — fiecare minut contează dacă mașina servește utilizatori.",
    cause,
    steps: [
      "Apasă „Pornește mașina” ca să readuci serviciul. Urmărește starea: după câteva secunde trebuie să apară „Pornită”.",
      "După pornire rulează diagnosticele „Erori de la pornirea anterioară” și „A fost oprit ceva din lipsă de memorie (OOM)?” — ele arată ce s-a întâmplat înainte de cădere.",
      "Dacă nu pornește: în Proxmox deschide task-ul de pornire (panoul Tasks) — mesajul indică motivul (storage plin, disc lipsă, RAM insuficient pe nod, lock rămas de la un backup).",
      "Dacă pornește dar cade din nou, nu o lăsa în buclă: oprește-o curat, verifică memoria nodului și spațiul storage-ului și abia apoi repornește-o.",
      "Dacă oprirea a fost intenționată (alt administrator), apasă „Recunoaște”.",
    ],
    fixes: compact([fx.start(c), fx.exec(c, "prev-boot-errors", "Vezi erorile de dinainte de cădere", "Citește jurnalul pornirii anterioare (după ce mașina a pornit)."), fx.exec(c, "oom-check", "Verifică dacă a fost OOM", "Caută în kernel urme de „Killed process”."), fx.retry(), fx.ack(c)]),
  };
}

function crashloop(c: Ctx): Body {
  const { e, now } = c;
  const m = store().meta.get(e.id);
  const ts = (m?.restarts ?? []).filter((t) => t > now - 3600_000).sort((a, b) => a - b);
  const gaps = ts.slice(1).map((t, i) => t - ts[i]);
  const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
  const { node, storages } = neighbours(e);
  const cause = [`${ts.length} căderi/reporniri în ultima oră: ${ts.map(hhmm).join(", ")}${avg ? `. Interval mediu: ~${Math.round(avg / 60_000)} minute` : ""}.`];
  if (avg && gaps.every((g) => Math.abs(g - avg) < avg * 0.25)) cause.push("Intervalele sunt aproape egale → seamănă cu ceva programat (cron, backup, job HA, memorie care se umple în același timp), nu cu o defecțiune aleatoare.");
  if (node && (node.memPct ?? 0) >= 90) cause.push(`Nodul ${e.node} are RAM la ${pct(node.memPct)}: OOM-killer pe gazdă e o cauză probabilă.`);
  const full = storages.filter((x) => (x.diskPct ?? 0) >= 95);
  if (full.length) cause.push(`Storage-ul ${full.map((x) => x.name).join(", ")} e aproape plin.`);
  cause.push("Alte cauze frecvente: kernel panic repetat după un update, aplicație care consumă toată memoria VM-ului, sistem de fișiere corupt (boot în buclă), watchdog care repornește o VM blocată.");
  return {
    title: "Buclă de cădere / reporniri repetate",
    category: "reboot",
    what: [`„${e.name}” a căzut/repornit de ${ts.length} ori în ultima oră.`],
    why: "O mașină care repornește repetat pierde conexiunile active, poate corupe date (opriri bruște) și de obicei ascunde o defecțiune care se va agrava. Nu se rezolvă singură.",
    cause,
    steps: [
      "Oprește bucla: „Oprește (curat)” — așa nu mai pierzi date la fiecare cădere cât investighezi.",
      "Pornește-o o singură dată și rulează imediat „Erori de la pornirea anterioară” și „OOM” ca să vezi motivul ultimei căderi.",
      "Verifică în Proxmox memoria și storage-ul nodului (Infrastructură). Dacă nodul e la limită, mută sau oprește alte VM-uri.",
      "Verifică dacă a fost un update recent în VM (apt/unattended-upgrades) — un kernel nou poate fi nestabil; la nevoie pornește din kernelul vechi din GRUB.",
      "Dacă e o aplicație care consumă tot RAM-ul, limitează-o (limite systemd/cgroup) sau mărește RAM-ul mașinii.",
    ],
    fixes: compact([fx.shutdown(c), fx.start(c), fx.exec(c, "prev-boot-errors", "Erori de la pornirea anterioară", "Ce s-a întâmplat înainte de ultima oprire."), fx.exec(c, "oom-check", "Verifică OOM", "Caută „Out of memory / Killed process”."), fx.exec(c, "recent-errors", "Erori recente de sistem", "Ultimele 60 de erori din jurnal."), fx.retry(), fx.ack(c)]),
  };
}

function reboot(c: Ctx): Body {
  const { e, now } = c;
  const m = store().meta.get(e.id);
  const { node } = neighbours(e);
  const cause: string[] = [];
  if (node?.uptime != null && m?.rebootAt && node.uptime * 1000 < now - m.rebootAt + 120_000)
    cause.push(`Nodul ${e.node} însuși a repornit recent (uptime ${fmtDuration(node.uptime)}): VM-urile au pornit odată cu el. Verifică de ce a repornit nodul (alimentare, kernel panic, actualizare).`);
  cause.push("A pornit la loc fără să o pornești tu: de obicei de la HA (High Availability), „Start at boot”, un watchdog sau o repornire programată în VM (unattended-upgrades / cron).");
  cause.push("Dacă a fost precedată de o cădere, rămâne întrebarea ce a oprit-o (vezi diagnosticele de mai jos).");
  return {
    title: "Mașina a repornit neașteptat",
    category: "reboot",
    what: [`„${e.name}” a repornit la ${m?.rebootAt ? new Date(m.rebootAt).toLocaleString("ro-RO") : "o oră necunoscută"}${e.uptime != null ? `; uptime acum ${fmtDuration(e.uptime)}` : ""}.`],
    why: "Serviciile au fost indisponibile în timpul repornirii, iar procesele nesalvate s-au pierdut. Dacă se repetă, indică o instabilitate (memorie, update, stocare).",
    cause,
    steps: [
      "Rulează „Erori de la pornirea anterioară” ca să vezi ce a precedat repornirea.",
      "Verifică dacă o aplicație/serviciu nu a pornit la loc („Servicii eșuate”).",
      "Dacă repornirea a fost programată (update automat), nu e o problemă — apasă „Recunoaște”.",
      "Dacă se întâmplă des, vei primi și alerta „Buclă de cădere”.",
    ],
    fixes: compact([fx.exec(c, "prev-boot-errors", "Erori de la pornirea anterioară", "Ce s-a întâmplat înainte de repornire."), fx.exec(c, "failed-services", "Servicii eșuate", "Verifică dacă totul a pornit la loc."), fx.exec(c, "oom-check", "Verifică OOM", "Caută „Killed process” în jurnalul kernelului."), fx.retry(), fx.ack(c)]),
  };
}

function mountKind(mount: string): "db" | "log" | "backup" | "root" | "other" {
  if (/mysql|mariadb|postgres|pgsql|mongo|redis|influx|elastic|clickhouse/i.test(mount)) return "db";
  if (/log/i.test(mount)) return "log";
  if (/backup/i.test(mount)) return "backup";
  if (mount === "/" || /^\/(var|usr|home|opt)?$/.test(mount)) return "root";
  return "other";
}

function disk(c: Ctx): Body {
  const { e, alert, now } = c;
  const s = store();
  const rule = alert?.rule ?? "disk";
  const mount = rule.startsWith("disk:") ? rule.slice(5) : null;
  const rt = s.rt.get(e.id);
  const fs = mount ? rt?.fs.find((f) => f.mountpoint === mount) : null;
  const value = fs?.pct ?? e.diskPct;
  const used = fs?.used ?? e.diskUsed;
  const total = fs?.total ?? e.diskTotal;
  const f = forecastDisk(s.hist.get(e.id));
  const kind = mount ? mountKind(mount) : "root";
  const cause: string[] = [];
  if (f) cause.push(`Ocuparea crește: ~+${f.slopePerHour.toFixed(1)} puncte procentuale pe oră (măsurat pe ultimele ${Math.round(f.spanMin)} minute). La acest ritm discul ajunge la 100% în ${fmtEtaHours(f.etaHours)}.`);
  else cause.push("În ultima oră ocuparea e stabilă: spațiul s-a umplut treptat în timp (log-uri, backup-uri, cache, date de aplicație), nu dintr-o dată.");
  if (kind === "db") cause.push("Partiția pare de date/bază de date: cauzele tipice sunt creșterea normală a datelor, jurnale binare/WAL nepurjate, tabele temporare mari sau un dump uitat.");
  else if (kind === "log") cause.push("Partiția de log-uri se umple când log-urile nu sunt rotite/comprimate sau o aplicație scrie în buclă erori.");
  else if (kind === "backup") cause.push("Partiția de backup-uri se umple când nu există retenție (backup-urile vechi nu sunt șterse).");
  else cause.push("Pe partiția sistemului cauzele tipice sunt: /var/log și jurnalul systemd, cache-ul apt, fișiere temporare, imagini Docker, nuclee vechi, core dump-uri.");
  const lastClean = s.events.filter((ev) => ev.entityId === e.id && ev.rule === "action:exec" && ev.severity === "info").pop();
  if (lastClean) cause.push(`Ultima acțiune de întreținere din dashboard: „${lastClean.message.split(" — ")[0]}”, acum ${ago(lastClean.ts, now)}.`);
  const others = (rt?.fs ?? []).filter((x) => x.mountpoint !== mount && x.pct >= 75).map((x) => `${x.mountpoint} ${pct(x.pct)}`);
  if (others.length) cause.push(`Alte partiții aproape pline: ${others.join(", ")}.`);
  const why =
    (value ?? 0) >= 95
      ? "Discul e aproape plin. La 100% aplicațiile nu mai pot scrie: bazele de date se opresc sau intră în read-only, log-urile se pierd, upload-urile eșuează, iar sistemul poate deveni instabil sau nu mai pornește corect."
      : "Când discul se umple, aplicațiile nu mai pot scrie (baze de date, log-uri, upload-uri) și serviciile pot cădea. E mult mai ușor de rezolvat acum decât după ce s-a umplut.";
  const safeClean = kind === "root" || kind === "log";
  const steps = [
    "Află ce ocupă spațiul: rulează „Cele mai mari directoare” și „Fișiere foarte mari” (butoanele de mai jos, nu modifică nimic).",
    safeClean ? "Rulează curățările sigure, pe rând: jurnal systemd, log-uri vechi arhivate, cache apt, /tmp. Se refac partițiile la câteva secunde după fiecare." : "Curățările automate din dashboard vizează partiția sistemului; pentru această partiție, șterge conform politicii aplicației (arhivează sau șterge ce nu mai trebuie).",
    kind === "db" ? "Pentru baze de date: nu șterge manual fișiere din directorul de date. Curăță prin baza de date (purge binlog / WAL, OPTIMIZE, DROP date vechi) sau arhivează pe alt disc." : "Dacă un singur fișier/director e uriaș și nu mai e necesar, șterge-l manual din VM (după ce îl verifici).",
    "Dacă discul e într-adevăr prea mic: extinde-l în Proxmox (VM → Hardware → Hard Disk → Disk Action → Resize), apoi în VM extinde partiția și sistemul de fișiere (growpart + resize2fs, sau xfs_growfs).",
    "Previne reapariția: configurează logrotate / retenție de backup-uri și monitorizează tendința în graficul „Disc”.",
  ];
  return {
    title: mount ? `Disc plin: ${mount} la ${pct(value)}` : `Disc plin la ${pct(value)}`,
    category: "space",
    what: compact([`${mount ? `Partiția ${mount}` : "Discul"}: ${pct(value, 1)} ocupat — ${fmtBytes(used)} din ${fmtBytes(total)} (liber ${fmtBytes(total != null && used != null ? total - used : null)}).`, f ? `Prognoză: se umple în ${fmtEtaHours(f.etaHours)}.` : null]),
    why,
    cause,
    steps,
    fixes: compact([
      fx.exec(c, "du-top", "Ce ocupă spațiul?", "Top 20 directoare după mărime (doar citire)."),
      fx.exec(c, "big-files", "Fișiere foarte mari", "Fișiere peste 500 MB (doar citire)."),
      safeClean && fx.exec(c, "journal-vacuum", "Curăță jurnalul systemd", "Păstrează ultimele 7 zile.", "low"),
      safeClean && fx.exec(c, "old-logs", "Șterge log-uri vechi arhivate", "Doar .gz/.1/.old mai vechi de 7 zile din /var/log.", "low"),
      safeClean && fx.exec(c, "apt-clean", "Golește cache-ul apt", "Nu dezinstalează nimic.", "safe"),
      safeClean && fx.exec(c, "tmp-clean", "Curăță /tmp", "Fișiere neatinse de 7 zile.", "low"),
      kind === "db" ? fx.exec(c, "inodes", "Verifică inode-urile", "Un disc poate fi plin și din lipsă de inode-uri.") : fx.exec(c, "docker-prune", "Docker: curăță neutilizatul", "Doar dacă ai Docker; nu atinge volumele.", "medium"),
      fx.retry(),
      fx.ack(c),
    ]),
  };
}

function diskForecast(c: Ctx): Body {
  const b = disk({ ...c, alert: c.alert });
  const s = store();
  const f = forecastDisk(s.hist.get(c.e.id));
  return {
    ...b,
    title: f ? `Discul se umple în ${fmtEtaHours(f.etaHours)}` : "Discul se umple curând",
    what: [f ? `La ritmul actual (+${f.slopePerHour.toFixed(1)}% pe oră, măsurat ${Math.round(f.spanMin)} min) discul ajunge la 100% în ${fmtEtaHours(f.etaHours)}.` : "Tendință de umplere detectată.", `Acum: ${pct(c.e.diskPct, 1)} ocupat.`],
    why: "Nu e încă plin, dar ritmul de creștere arată că se va umple în curând. Intervenind acum eviți căderea serviciilor când discul ajunge la 100%.",
  };
}

function cpu(c: Ctx): Body {
  const { e } = c;
  const s = store();
  const rt = s.rt.get(e.id);
  const h = s.hist.get(e.id);
  const { node, sameNode } = neighbours(e);
  const cause: string[] = [];
  const last = (h?.cpu ?? []).slice(-12).filter((x): x is number => x != null);
  if (last.length >= 6) {
    const avg = last.reduce((a, b) => a + b, 0) / last.length;
    const min = Math.min(...last);
    cause.push(min >= 80 ? `Încărcarea e continuă (minim ${pct(min)}, medie ${pct(avg)} în ultimele citiri): un proces consumă constant procesor, nu e un vârf scurt.` : `Încărcarea oscilează (medie ${pct(avg)}, minim ${pct(min)}): vârfuri repetate, probabil joburi periodice sau trafic în valuri.`);
  }
  if (node && (node.cpu ?? 0) >= 80) cause.push(`Nodul ${e.node} e și el încărcat (${pct(node.cpu)}). Cu ${sameNode.length + 1} mașini pe nod, VM-urile își fură resurse între ele („noisy neighbour”).`);
  else if (node) cause.push(`Nodul ${e.node} are CPU la ${pct(node.cpu)}: problema e locală acestei VM, nu a nodului.`);
  const hot = sameNode.filter((x) => (x.cpu ?? 0) >= 80).map((x) => x.name);
  if (hot.length) cause.push(`Alte mașini încărcate pe același nod: ${hot.join(", ")}.`);
  const ai = agentOf(e);
  if (ai?.topCpu.length) cause.unshift(`Procesele care consumă acum cel mai mult CPU: ${procLine(ai.topCpu, "cpu")}.`);
  if (ai?.load) cause.push(`Încărcarea medie a sistemului (1/5/15 min): ${ai.load.map((x) => x.toFixed(2)).join(" / ")} la ${ai.cpus} nuclee — peste ${ai.cpus} înseamnă că procesele așteaptă la coadă după procesor.`);
  cause.push(`Mașina are ${e.cpus ?? "?"} vCPU. Cauze tipice: proces blocat într-o buclă, interogări grele de bază de date, backup/antivirus/indexare, trafic crescut, sau un atac (ex. cryptominer).`);
  return {
    title: `CPU foarte încărcat: ${pct(e.cpu)}`,
    category: "performance",
    what: [`CPU: ${pct(e.cpu, 1)} (${rt?.cpuStreak ?? "?"} citiri consecutive peste prag).`, `${e.cpus ?? "?"} vCPU alocate.`],
    why: "Un procesor saturat face aplicațiile lente sau le blochează (timeout-uri, cereri pierdute) și poate afecta și celelalte mașini de pe același nod.",
    cause,
    steps: [
      "Vezi ce consumă: rulează „Procese care consumă CPU”. Primul proces din listă e de obicei vinovatul.",
      "Verifică încărcarea medie („Încărcare și timp de funcționare”): dacă load average ≫ numărul de nuclee, mașina e într-adevăr suprasolicitată.",
      "Dacă procesul e legitim (backup, job programat) și trece singur, nu e nimic de făcut — ridică pragul în „Setări” dacă e normal pentru această mașină.",
      "Dacă e un proces blocat: repornește serviciul respectiv (comandă personalizată, ex. systemctl restart nume) sau repornește mașina.",
      "Dacă încărcarea e legitimă și constantă: mărește numărul de vCPU (Hardware → Processors; necesită repornire) sau mută mașina pe un nod mai liber.",
    ],
    fixes: compact([fx.exec(c, "top-cpu", "Ce consumă CPU?", "Top 15 procese după procesor."), fx.exec(c, "uptime", "Încărcare medie", "load average vs. numărul de nuclee."), fx.exec(c, "failed-services", "Servicii eșuate", "Un serviciu care tot repornește poate consuma CPU."), fx.reboot(c), fx.retry(), fx.ack(c)]),
  };
}

function mem(c: Ctx): Body {
  const { e } = c;
  const { node } = neighbours(e);
  const cause = [
    "Atenție: Proxmox poate raporta ca „folosită” și memoria de tip cache a Linux-ului. Aceea se eliberează singură când aplicațiile au nevoie, deci valoarea poate părea mai mare decât consumul real. Verifică cu „Procese care consumă RAM” (coloana „available”).",
    "Cauze reale tipice: scurgere de memorie într-o aplicație (consum care crește continuu), cache de bază de date configurat prea mare, prea multe procese/conexiuni, sau VM subdimensionată.",
  ];
  if (node && (node.memPct ?? 0) >= 85) cause.push(`Nodul ${e.node} are RAM la ${pct(node.memPct)} — dacă gazda rămâne fără memorie, poate opri VM-uri (OOM).`);
  const ai = agentOf(e);
  if (ai) {
    cause.shift(); // agentul măsoară memoria disponibilă real, fără cache: nu mai e cazul avertismentului despre cache
    cause.unshift(`Memoria e măsurată de agent ca „total − disponibilă”, deci NU include cache-ul care se eliberează singur: ocuparea e reală. Disponibil acum: ${fmtBytes(ai.memAvailable)}${ai.swapUsed ? `, swap folosit: ${fmtBytes(ai.swapUsed)} (semn de presiune pe memorie)` : ""}.`);
    if (ai.topMem.length) cause.splice(1, 0, `Procesele care ocupă cel mai mult RAM: ${procLine(ai.topMem, "mem")}.`);
  }
  return {
    title: `Memorie RAM ocupată: ${pct(e.memPct)}`,
    category: "performance",
    what: [`RAM: ${pct(e.memPct, 1)} — ${fmtBytes(e.memUsed)} din ${fmtBytes(e.memTotal)}.`],
    why: "Dacă memoria se termină, sistemul folosește swap (foarte lent) sau kernelul oprește procese (OOM-killer), de obicei exact cele mari: baza de date, serverul de aplicații.",
    cause,
    steps: [
      "Rulează „Procese care consumă RAM”. Dacă „available” e mare (>20% din total), e doar cache: nu e o problemă reală — ridică pragul RAM din „Praguri”.",
      "Dacă „available” e mic: identifică procesul care ocupă cel mai mult (primul din listă) și verifică dacă consumul crește continuu (scurgere).",
      "Rulează „A fost oprit ceva din lipsă de memorie (OOM)?” — dacă da, problema e deja gravă.",
      "Repornește serviciul vinovat sau mărește RAM-ul VM-ului (Hardware → Memory; poate cere repornire).",
    ],
    fixes: compact([fx.exec(c, "top-mem", "Ce consumă RAM?", "Memoria liberă + top 15 procese."), fx.exec(c, "oom-check", "Verifică OOM", "Caută procese oprite din lipsă de memorie."), fx.reboot(c), fx.retry(), fx.ack(c)]),
  };
}

function agent(c: Ctx): Body {
  const { e, now } = c;
  const rt = store().rt.get(e.id);
  const cause: string[] = [];
  if (rt?.agentLastOk) cause.push(`Ultimul răspuns al agentului: acum ${ago(rt.agentLastOk, now)}.`);
  if ((e.cpu ?? 100) < 1 && (e.netInRate ?? 1) < 100 && (e.netOutRate ?? 1) < 100) cause.push("CPU ≈ 0% și fără trafic de rețea: mașina pare înghețată (blocată), nu doar agentul oprit.");
  else cause.push("Mașina consumă CPU/rețea normal, deci probabil doar serviciul qemu-guest-agent nu rulează în VM.");
  cause.push("Alte cauze: VM tocmai a pornit (agentul pornește după boot), pachetul qemu-guest-agent a fost dezinstalat sau serviciul oprit după un update.");
  return {
    title: "QEMU guest agent nu răspunde",
    category: "agent",
    what: [`${rt?.agentFails ?? "?"} verificări consecutive fără răspuns de la agent.`],
    why: "Fără agent nu pot citi spațiul de pe disc din interiorul VM, nu pot rula comenzi de întreținere și oprirea curată (shutdown) poate eșua. Poate fi și semn că VM-ul e blocat.",
    cause,
    steps: [
      "Apasă „Reverifică acum” (poate fi doar o întârziere după pornire).",
      "Deschide Console în Proxmox și rulează: systemctl status qemu-guest-agent. Dacă e oprit: systemctl enable --now qemu-guest-agent.",
      "Dacă pachetul lipsește: apt install qemu-guest-agent (Debian/Ubuntu) sau yum install qemu-guest-agent (RHEL). Mai simplu: rulează în VM scriptul din proiect, „sudo bash scripts/vm/prepare-guest.sh”, care instalează și pornește agentul și face restul pregătirii (jurnal, curățare).",
      "Verifică în Proxmox → Options → „QEMU Guest Agent” = Enabled.",
      "Dacă VM-ul nu răspunde deloc (nici în Console): repornește-l („Repornește”); dacă nici asta nu merge, oprește-l forțat și pornește-l din nou.",
    ],
    fixes: compact([fx.retry("Reverifică acum", "Încearcă din nou să contacteze agentul."), fx.reboot(c), fx.ack(c)]),
  };
}

function agentDisabled(c: Ctx): Body {
  const { e } = c;
  return {
    title: "QEMU guest agent dezactivat",
    category: "agent",
    what: [`Agentul nu e activat pentru „${e.name}”. Spațiul de pe disc din interiorul VM nu e monitorizat.`],
    why: "Fără agent nu primești alerte de disc plin pentru această mașină (Proxmox vede doar dimensiunea discului virtual) și nu poți rula comenzi sau curățări din dashboard.",
    cause: ["Agentul nu a fost activat la crearea VM-ului sau a fost dezactivat. Activarea are două părți: opțiunea din Proxmox și pachetul qemu-guest-agent instalat în VM."],
    steps: [
      "Apasă „Activează agentul în Proxmox” (setează Options → QEMU Guest Agent = Enabled).",
      "Oprește complet mașina („Oprește (curat)”) și pornește-o din nou — repornirea simplă din interior nu aplică opțiunea.",
      "În VM instalează agentul: apt install qemu-guest-agent && systemctl enable --now qemu-guest-agent — sau rulează scriptul din proiect: „sudo bash scripts/vm/prepare-guest.sh” (instalează agentul, limitează jurnalul și adaugă o curățare săptămânală).",
      "După câteva secunde dashboard-ul începe să citească partițiile.",
    ],
    fixes: compact([{ id: "enable-agent", kind: "config" as const, action: "enable-agent" as const, label: "Activează agentul în Proxmox", description: "Setează agent=1 în configurația VM. Se aplică la următoarea oprire + pornire.", risk: "low" as const, disabled: !c.serverActions ? "Acțiuni dezactivate pe acest server (mod doar citire)" : undefined }, fx.shutdown(c), fx.retry()]),
  };
}

function unreachable(c: Ctx): Body {
  const msg = store().servers.get(c.e.serverId)?.lastError ?? c.alert?.message ?? "";
  const cause: string[] = [];
  if (/ECONNREFUSED/i.test(msg)) cause.push("Conexiune refuzată: serverul răspunde dar portul 8006 nu e deschis — serviciul pveproxy e oprit sau portul/adresa din configurare e greșită.");
  else if (/ETIMEDOUT|timeout|EHOSTUNREACH|ENETUNREACH/i.test(msg)) cause.push("Timeout / gazdă inaccesibilă: serverul e oprit, nu are rețea sau un firewall blochează conexiunea.");
  else if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) cause.push("Numele serverului nu se rezolvă (DNS). Verifică adresa din PROXMOX_SERVERS sau folosește IP-ul.");
  else if (/ticket|401|invalid|expired/i.test(msg)) cause.push("Token API invalid sau expirat: serverul răspunde, dar refuză autentificarea.");
  else if (/certificate|self.signed|DEPTH_ZERO|UNABLE_TO_VERIFY/i.test(msg)) cause.push("Problemă de certificat TLS. Pentru certificat self-signed setează \"insecureTls\": true în PROXMOX_SERVERS.");
  else cause.push(`Eroare raportată: ${msg || "necunoscută"}.`);
  cause.push("Cât timp serverul nu răspunde, nu pot vedea nimic din mașinile lui; ultimele valori citite rămân afișate cu ora ultimei citiri.");
  return {
    title: "Serverul Proxmox nu răspunde",
    category: "connectivity",
    what: [`Eroare: ${msg || "necunoscută"}`, `Ultima citire reușită: acum ${ago(store().servers.get(c.e.serverId)?.lastOk)}.`],
    why: "Cât timp serverul nu răspunde, nu pot detecta căderi, discuri pline sau alte probleme ale mașinilor lui. Poate fi chiar serverul căzut (toate mașinile lui sunt atunci oprite).",
    cause,
    steps: [
      "Verifică dacă serverul pornește: ping către adresa lui, acces fizic/IPMI/iDRAC.",
      "Din alt calculator deschide https://ADRESA:8006 — dacă nu se deschide, pe server rulează: systemctl status pveproxy pvedaemon (și repornește-le dacă sunt oprite).",
      "Verifică firewall-ul (portul 8006) între acest dashboard și server.",
      "Dacă răspunde 401: creează un token nou (Datacenter → Permissions → API Tokens) și actualizează PROXMOX_SERVERS.",
      "După ce rezolvi, apasă „Reverifică acum”.",
    ],
    fixes: compact([fx.retry("Reîncearcă conexiunea acum", "Încearcă imediat să citești serverul."), fx.ack(c)]),
  };
}

function nodeOffline(c: Ctx): Body {
  const { e } = c;
  const all = [...store().entities.values()];
  const onNode = all.filter((x) => x.serverId === e.serverId && x.node === e.name && GUEST(x));
  const others = all.filter((x) => x.serverId === e.serverId && x.kind === "node" && x.id !== e.id);
  return {
    title: `Nodul ${e.name} este offline`,
    category: "connectivity",
    what: [`Nodul ${e.name} nu e „online” în cluster.`, `${onNode.length} mașini de pe el au stare necunoscută acum.`, others.length ? `Alte noduri: ${others.map((x) => `${x.name} (${x.status})`).join(", ")}.` : "Nu există alte noduri în cluster."],
    why: "Toate mașinile de pe acest nod sunt probabil oprite sau inaccesibile. Într-un cluster fără HA nu pornesc singure pe alt nod.",
    cause: ["Nodul e oprit (alimentare, hardware), a pierdut rețeaua către cluster sau serviciile corosync/pve-cluster sunt oprite.", "Dacă mai multe noduri sunt offline deodată, e probabil o problemă de rețea comună (switch) sau pierdere de quorum."],
    steps: [
      "Verifică fizic/IPMI dacă nodul e pornit și are rețea.",
      "Dacă e pornit, pe nod rulează: pvecm status și systemctl status corosync pve-cluster pveproxy.",
      "Dacă lipsește quorumul și știi sigur că celelalte noduri sunt oprite: pvecm expected 1 (cu grijă!) pentru a putea porni mașinile.",
      "După ce nodul revine, mașinile cu „Start at boot” pornesc singure; restul le pornești din dashboard.",
    ],
    fixes: compact([fx.retry(), fx.ack(c)]),
  };
}

function storageOffline(c: Ctx): Body {
  return {
    title: `Storage indisponibil: ${c.e.name}`,
    category: "storage",
    what: [c.alert?.message ?? `Storage-ul ${c.e.name} nu e disponibil.`],
    why: "VM-urile cu discuri pe acest storage nu pot citi/scrie, iar backup-urile către el eșuează. Poate duce la blocarea sau oprirea mașinilor.",
    cause: ["Storage de rețea (NFS/CIFS/PBS) inaccesibil: serverul de storage oprit, rețea întreruptă sau credențiale schimbate.", "Pe storage local: disc defect, ZFS/LVM degradat sau montare eșuată."],
    steps: [
      "În Proxmox → Datacenter → Storage verifică starea; pe nod rulează: pvesm status.",
      "Pentru NFS/CIFS: verifică serverul de storage (pornit? partajarea activă?) și rețeaua dintre el și nod.",
      "Pentru ZFS: zpool status; pentru LVM: vgs și lvs.",
      "Reactivează storage-ul după ce rezolvi cauza și apasă „Reverifică acum”.",
    ],
    fixes: compact([fx.retry(), fx.ack(c)]),
  };
}

function storageSpace(c: Ctx): Body {
  const { e } = c;
  const stNode = e.kind === "node";
  return {
    title: `${stNode ? "Discul nodului" : "Storage-ul"} ${e.name} ocupat ${pct(e.diskPct)}`,
    category: "space",
    what: [`${fmtBytes(e.diskUsed)} din ${fmtBytes(e.diskTotal)} ocupat (${pct(e.diskPct, 1)}).`],
    why: stNode ? "Când discul sistemului gazdei se umple, Proxmox nu mai poate scrie configurații și log-uri; serviciile și VM-urile pot cădea." : "Când storage-ul se umple, VM-urile nu mai pot scrie pe discurile lor (se blochează sau se opresc) și backup-urile eșuează.",
    cause: stNode
      ? ["Log-uri (/var/log), imagini ISO/șabloane în /var/lib/vz, backup-uri locale sau pachete vechi."]
      : ["Backup-uri vechi nepurjate, imagini de disc (thin-provisioning supra-alocat), snapshot-uri uitate, discuri orfane rămase de la VM-uri șterse, ISO-uri."],
    steps: stNode
      ? ["În shell-ul nodului: du -xh /var --max-depth=2 | sort -rh | head, pentru a vedea ce ocupă.", "Șterge ISO-uri/șabloane nefolosite din Storage → Content și golește cache-ul apt (apt-get clean).", "Curăță jurnalul: journalctl --vacuum-time=7d."]
      : ["Datacenter → Storage → alege storage-ul → Content: șterge backup-uri vechi, ISO-uri și discuri „unused”/orfane.", "Setează retenția automată: în job-ul de backup (Prune / „Keep last N”).", "Șterge snapshot-urile vechi ale VM-urilor (VM → Snapshots).", "Dacă e supra-alocat (thin), extinde storage-ul sau mută discuri pe alt storage."],
    fixes: compact([fx.retry(), fx.ack(c)]),
  };
}

function backup(c: Ctx): Body {
  const { e, now } = c;
  const s = store();
  const m = s.meta.get(e.id);
  const msg = m?.backupFailMsg ?? "";
  const ev = [...s.events].reverse().find((x) => x.entityId === e.id && x.rule === "task:vzdump" && SEV_RANK[x.severity] >= SEV_RANK.warning);
  const log = ev?.detail ?? "";
  const hay = `${msg}\n${log}`;
  const cause: string[] = [];
  if (/no space left|not enough space|quota/i.test(hay)) cause.push("Storage-ul de backup e plin: nu mai are loc pentru arhiva nouă.");
  if (/not online|unavailable|connection (refused|timed out)|no route|unreachable|mount/i.test(hay)) cause.push("Storage-ul de backup nu e accesibil (NFS/CIFS/Proxmox Backup Server oprit sau rețea întreruptă).");
  if (/lock|locked/i.test(hay)) cause.push("Mașina e blocată de altă operațiune (backup/snapshot/migrare în curs sau rămasă agățată). Un „lock” vechi trebuie eliminat cu: qm unlock ID.");
  if (/guest agent|freeze|fsfreeze|qmp/i.test(hay)) cause.push("Agentul QEMU nu a putut îngheța sistemul de fișiere pentru snapshot — agentul e oprit sau blocat în VM.");
  if (/permission|authentication|denied|forbidden/i.test(hay)) cause.push("Permisiuni/credențiale: utilizatorul de backup nu are acces la storage sau token-ul PBS a expirat.");
  if (/timeout|timed out/i.test(hay) && cause.length === 0) cause.push("Timeout: backup-ul a durat prea mult sau storage-ul a răspuns prea lent.");
  if (!cause.length) cause.push("Mesajul nu indică o cauză cunoscută; citește log-ul complet al task-ului (jurnal → „detalii”).");
  return {
    title: "Backup eșuat",
    category: "backup",
    what: [`Ultimul backup a eșuat acum ${ago(m?.backupFailedAt, now)}${msg ? `: ${msg}` : ""}.`, "Problema rămâne până apare un backup reușit mai nou."],
    why: "Fără backup valid, o defecțiune sau o ștergere accidentală te poate costa datele definitiv. Cu cât trece mai mult timp fără backup reușit, cu atât riști mai mult.",
    cause,
    steps: [
      "Deschide jurnalul mașinii și apasă „detalii” la evenimentul de backup eșuat: ultimele linii din log arată eroarea exactă.",
      "Rezolvă cauza de mai sus (spațiu liber pe storage, conectivitate, lock, agent).",
      "Rulează manual un backup: în Proxmox → VM → Backup → „Backup now”, sau așteaptă următoarea rulare programată.",
      "Când apare un backup reușit, problema dispare singură.",
    ],
    fixes: compact([fx.retry("Reverifică", "Caută un backup reușit mai nou."), e.kind === "qemu" && fx.exec(c, "failed-services", "Servicii eșuate (în VM)", "Verifică dacă agentul/serviciile sunt ok."), fx.ack(c)]),
  };
}

function missing(c: Ctx): Body {
  return {
    title: "Resursa nu mai apare în Proxmox",
    category: "storage",
    what: [`„${c.e.name}” nu mai e raportată de Proxmox.`],
    why: "Dacă mașina a fost ștearsă intenționat nu e o problemă; dacă nu, ea a dispărut din inventar (ștearsă, mutată sau configurație coruptă).",
    cause: ["A fost ștearsă sau mutată pe alt cluster/nod necunoscut de dashboard.", "Nodul pe care se afla nu mai raportează resursele."],
    steps: ["Verifică în Proxmox dacă mașina mai există.", "Dacă ștergerea a fost intenționată, ignoră: alerta dispare singură după 24 de ore.", "Dacă nu, restaurează din backup."],
    fixes: compact([fx.retry(), fx.ack(c)]),
  };
}

function stopped(c: Ctx): Body {
  const { e, now } = c;
  const s = store();
  const m = s.meta.get(e.id);
  const ev = [...s.events].reverse().find((x) => x.entityId === e.id && x.type === "state" && /oprit/i.test(x.message));
  const since = m?.lastStateChange ?? null;
  const manual = ev && /manual/i.test(ev.message);
  return {
    title: "Mașină oprită",
    category: "stopped",
    what: [since ? `Oprită de ${ago(since, now)} (din ${new Date(since).toLocaleString("ro-RO")}).` : "Este oprită (de la prima citire; nu știu de când).", manual ? "Oprită manual (din Proxmox sau dashboard)." : "Nu am văzut o comandă de oprire — poate fi oprită de mult timp."],
    why: "Nu e neapărat o problemă: o mașină oprită intenționat e normală. Dar serviciile ei nu rulează, iar dacă ar trebui să ruleze, utilizatorii o simt.",
    cause: [manual ? "Oprirea a fost cerută manual, deci probabil intenționată." : "Cauza nu e cunoscută: poate fi oprită intenționat sau lăsată oprită după o intervenție."],
    steps: e.source === "agent"
      ? ["Mașina nu mai trimite date, iar oprirea a fost cerută/așteptată. Dacă trebuie să ruleze, pornește-o din hipervizor (Proxmox etc.) sau fizic — agentul nu poate porni o mașină oprită.", "După pornire, agentul se reconectează singur și mașina apare în dashboard."]
      : ["Dacă mașina trebuie să ruleze: apasă „Pornește mașina”.", "Dacă e intenționat oprită (mașină de test, scoasă din uz), nu e nimic de făcut.", "Ca să pornească singură după repornirea nodului: Proxmox → VM → Options → „Start at boot” = Yes."],
    fixes: compact([fx.start(c)]),
  };
}

/** Mașină cu agent care nu mai trimite date. */
function downAgent(c: Ctx): Body {
  const { e, now } = c;
  const m = store().meta.get(e.id);
  const since = m?.downSince ?? e.lastStateChange;
  const dn = downNeighbours(e);
  const cause = [
    `Ultimul raport primit: acum ${ago(since, now)} (din ${since ? new Date(since).toLocaleString("ro-RO") : "o oră necunoscută"}). De atunci nu mai vine nimic de la agent și nu ai cerut tu oprirea.`,
    "Dashboard-ul nu poate ști exact ce s-a întâmplat — din afară se văd la fel: mașina s-a oprit/blocat, rețeaua dintre mașină și dashboard e întreruptă, sau serviciul pvmon-agent s-a oprit.",
  ];
  if (dn.length) cause.push(`Și alte ${dn.length} mașini au căzut deodată (${dn.map((x) => x.name).join(", ")}): probabil problema e comună (rețea, gazdă de virtualizare, curent).`);
  const restarts = (m?.restarts ?? []).filter((t) => t > now - 24 * 3600_000).length;
  if (restarts > 1) cause.push(`A dispărut de ${restarts} ori în ultimele 24 de ore — nu e un incident izolat.`);
  return {
    title: "Mașina nu mai trimite date",
    category: "down",
    what: [`„${e.name}” nu a mai raportat de ${ago(since, now)}.`],
    why: "Dacă mașina e într-adevăr căzută, serviciile ei sunt indisponibile. Dacă doar rețeaua sau agentul sunt oprite, mașina funcționează dar nu o mai poți monitoriza sau controla.",
    cause,
    steps: [
      "Verifică dacă mașina rulează: din hipervizor (Proxmox/VirtualBox/cloud) sau fizic — ecranul/consola, sau „ping” către adresa ei.",
      "Dacă răspunde la ping/SSH: intră pe ea și rulează „systemctl status pvmon-agent” (și „journalctl -u pvmon-agent -n 30”). Repornește serviciul dacă e oprit: „systemctl restart pvmon-agent”.",
      "Dacă nu răspunde deloc: pornește-o din hipervizor. Dacă pornește și cade din nou, verifică memoria și discul gazdei (vezi mașinile de pe același nod).",
      "Dacă problema e rețeaua: verifică că mașina ajunge la adresa dashboard-ului (curl către adresa din /etc/pvmon-agent.conf) și că firewall-ul/VPN-ul sunt în regulă.",
      "Dacă oprirea a fost intenționată, apasă „Recunoaște”.",
    ],
    fixes: compact([fx.start(c), fx.retry("Reverifică acum", "Verifică dacă a trimis între timp un raport."), fx.ack(c)]),
  };
}

/** Un serviciu systemd a căzut (raportat de agent). */
function service(c: Ctx): Body {
  const { e, alert, now } = c;
  const unit = (alert?.rule ?? "service:?").slice("service:".length);
  const s = store();
  const info = agentOf(e);
  const unitBase = unit.replace(/[.]service$/, "");
  const logs = s.events.filter((x) => x.entityId === e.id && x.rule === "log" && x.message.toLowerCase().includes(unitBase.toLowerCase())).slice(-3).reverse();
  const cause: string[] = [];
  if (logs.length) for (const l of logs) cause.push(`Din jurnalul mașinii (${new Date(l.ts).toLocaleTimeString("ro-RO")}): ${l.message}`);
  cause.push("systemd marchează un serviciu „failed” când procesul s-a oprit cu eroare, a fost oprit de kernel (OOM — memorie epuizată), nu a putut porni (configurare greșită, port ocupat, dependență lipsă) sau a depășit limita de reporniri automate.");
  if ((e.memPct ?? 0) >= 85) cause.push(`Memoria mașinii e ocupată ${pct(e.memPct)}: un proces oprit din lipsă de memorie e o cauză probabilă (verifică „A fost oprit ceva din lipsă de memorie (OOM)?”).`);
  if ((e.diskPct ?? 0) >= 90) cause.push(`Discul e ${pct(e.diskPct)} plin: multe servicii (baze de date, aplicații care scriu fișiere) cad când nu mai pot scrie.`);
  if (info?.rebootRequired) cause.push("Mașina așteaptă o repornire după update-uri: un serviciu actualizat poate fi rămas într-o stare inconsistentă până la repornire.");
  return {
    title: `Serviciul ${unit} a căzut`,
    category: "performance",
    what: [`Unitatea systemd „${unit}” e în starea „failed” pe „${e.name}”.`, alert ? `Detectat acum ${ago(alert.firstSeen, now)}.` : ""].filter(Boolean),
    why: "Funcționalitatea oferită de acest serviciu este indisponibilă până îl repornești (de exemplu un site, o bază de date sau un job de backup). Restul mașinii poate funcționa normal, de aceea nu apare ca „mașină căzută”.",
    cause,
    steps: [
      "Vezi de ce a căzut: apasă „Jurnalul serviciului” (ultimele 60 de linii). Ultimele rânduri dinainte de oprire spun de obicei motivul.",
      "Verifică starea: „Starea serviciului” arată codul de ieșire și dacă a fost omorât de sistem.",
      "Dacă cauza e rezolvată sau a fost trecătoare (ex. memorie), apasă „Repornește serviciul”. Dacă pică din nou imediat, nu insista: problema e de configurare sau de resurse.",
      "Dacă cade mereu: verifică spațiul pe disc, memoria și ultimele modificări de configurare; la nevoie repornește mașina.",
    ],
    fixes: compact([
      fx.exec(c, "svc-logs", "Jurnalul serviciului", `Ultimele 60 de linii pentru ${unit} (doar citire).`, "safe", unit),
      fx.exec(c, "svc-status", "Starea serviciului", "systemctl status (doar citire).", "safe", unit),
      fx.exec(c, "svc-restart", "Repornește serviciul", `systemctl restart ${unit}, apoi verifică dacă e activ.`, "medium", unit),
      fx.exec(c, "recent-errors", "Erori recente de sistem", "Ultimele 60 de erori din jurnal."),
      fx.exec(c, "oom-check", "Verifică OOM", "Caută procese oprite din lipsă de memorie."),
      fx.retry(),
      fx.ack(c),
    ]),
  };
}

/** Informativ: mașina cere o repornire (update de kernel/pachete) — doar pentru mașini cu agent. */
function rebootRequired(c: Ctx): Body {
  return {
    title: "Repornire necesară după update-uri",
    category: "reboot",
    what: [`„${c.e.name}” a instalat update-uri care se aplică complet doar după o repornire (fișierul /var/run/reboot-required există).`],
    why: "Până la repornire rulează încă versiuni vechi ale unor componente (kernel, librării), inclusiv cu vulnerabilități deja reparate în update.",
    cause: ["Un update de securitate sau de kernel (unattended-upgrades / apt) a cerut repornire."],
    steps: ["Alege un moment potrivit (serviciile sunt indisponibile câteva zeci de secunde).", "Apasă „Repornește (curat)”. După repornire, mașina revine singură în dashboard."],
    fixes: compact([fx.reboot(c)]),
  };
}

/* ───────────────────────────── asamblare ───────────────────────────── */

function builderFor(rule: string, e: Entity): ((c: Ctx) => Body) | null {
  const r = rule.split(":")[0];
  switch (r) {
    case "down": return down;
    case "crashloop": return crashloop;
    case "reboot": return reboot;
    case "disk": return e.kind === "node" || e.kind === "storage" ? storageSpace : disk;
    case "disk-forecast": return e.kind === "node" || e.kind === "storage" ? storageSpace : diskForecast;
    case "service": return service;
    case "cpu": return cpu;
    case "mem": return mem;
    case "agent": return agent;
    case "unreachable": return unreachable;
    case "node-offline": return nodeOffline;
    case "storage-offline": return storageOffline;
    case "backup": return backup;
    case "missing": return missing;
    default: return null;
  }
}

const related = (id: string): LogEvent[] => store().events.filter((x) => x.entityId === id).slice(-6).reverse();

export function buildProblems(entityId?: string): ProblemsResponse {
  const s = store();
  const now = Date.now();
  const problems: Problem[] = [];
  const actionsOf = (e: Entity) => s.servers.get(e.serverId)?.actions ?? false;

  for (const a of s.alerts.values()) {
    const e = s.entities.get(a.entityId);
    if (!e || (entityId && e.id !== entityId)) continue;
    const b = builderFor(a.rule, e)?.({ e, alert: a, serverActions: actionsOf(e), now });
    if (!b) continue;
    problems.push({
      key: a.key, entityId: e.id, entityName: e.name, entityKind: e.kind, serverName: e.serverName, node: e.node, rule: a.rule,
      severity: a.severity, informational: false, summary: a.message, since: a.firstSeen, lastSeen: a.lastSeen, acknowledged: a.acknowledged, alertKey: a.key,
      related: related(e.id), ...b,
    });
  }

  // informative: mașini oprite (fără alertă „down”) și agent dezactivat
  for (const e of s.entities.values()) {
    if (!GUEST(e) || (entityId && e.id !== entityId)) continue;
    const c: Ctx = { e, alert: null, serverActions: actionsOf(e), now };
    if (e.status === "stopped" && !s.alerts.has(`${e.id}|down`)) {
      const m = s.meta.get(e.id);
      problems.push({
        key: `${e.id}|stopped`, entityId: e.id, entityName: e.name, entityKind: e.kind, serverName: e.serverName, node: e.node, rule: "stopped",
        severity: "info", informational: true, summary: m?.lastStateChange ? `Oprită de ${ago(m.lastStateChange, now)}` : "Oprită", since: m?.lastStateChange ?? null, lastSeen: e.lastRead, acknowledged: false, alertKey: null,
        related: related(e.id), ...stopped(c),
      });
    }
    if (e.source === "agent" && e.status === "running" && agentOf(e)?.rebootRequired) {
      problems.push({
        key: `${e.id}|reboot-required`, entityId: e.id, entityName: e.name, entityKind: e.kind, serverName: e.serverName, node: e.node, rule: "reboot-required",
        severity: "info", informational: true, summary: "Update-uri instalate: se aplică după repornire", since: null, lastSeen: e.lastRead, acknowledged: false, alertKey: null,
        related: related(e.id), ...rebootRequired(c),
      });
    }
    if (e.kind === "qemu" && e.status === "running" && s.rt.get(e.id)?.agent === "disabled") {
      problems.push({
        key: `${e.id}|agent-disabled`, entityId: e.id, entityName: e.name, entityKind: e.kind, serverName: e.serverName, node: e.node, rule: "agent-disabled",
        severity: "info", informational: true, summary: "Agentul QEMU nu e activat: discul din interior nu e monitorizat", since: null, lastSeen: e.lastRead, acknowledged: false, alertKey: null,
        related: related(e.id), ...agentDisabled(c),
      });
    }
  }

  problems.sort((a, b) => Number(a.informational) - Number(b.informational) || Number(a.acknowledged) - Number(b.acknowledged) || SEV_RANK[b.severity] - SEV_RANK[a.severity] || (b.since ?? 0) - (a.since ?? 0));

  const counts = { down: 0, stopped: 0, recent: 0, space: 0, performance: 0, connectivity: 0, backup: 0, agent: 0, reboot: 0, storage: 0 } as Record<ProblemCategory, number>;
  for (const p of problems) counts[p.category]++;

  // tabloul stării mașinilor
  const item = (e: Entity, note: string, since: number | null, sev: Severity | null): BoardItem => ({
    entityId: e.id, name: e.name, kind: e.kind, node: e.node, serverName: e.serverName, since, note, severity: sev, canStart: actionsOf(e) && e.status === "stopped",
  });
  const guests = [...s.entities.values()].filter(GUEST);
  const board = { down: [] as BoardItem[], stopped: [] as BoardItem[], recent: [] as BoardItem[], reboots: [] as BoardItem[] };
  for (const e of guests) {
    const m = s.meta.get(e.id);
    const since = m?.lastStateChange ?? null;
    if (s.alerts.has(`${e.id}|down`)) board.down.push(item(e, `oprită neașteptat de ${ago(m?.downSince ?? since, now)}`, m?.downSince ?? since, "critical"));
    else if (e.status === "stopped") board.stopped.push(item(e, since ? `oprită de ${ago(since, now)}` : "oprită (nu știu de când)", since, null));
    else if (e.status === "running" && since && now - since < 24 * 3600_000) board.recent.push(item(e, `pornită acum ${ago(since, now)}`, since, null));
    const rs = (m?.restarts ?? []).filter((t) => t > now - 24 * 3600_000).length;
    if (rs > 0 || s.alerts.has(`${e.id}|reboot`) || s.alerts.has(`${e.id}|crashloop`)) board.reboots.push(item(e, `${rs || 1} ${rs === 1 || rs === 0 ? "cădere/repornire" : "căderi/reporniri"} în ultimele 24 h`, m?.rebootAt ?? m?.restarts?.[m.restarts.length - 1] ?? null, s.alerts.has(`${e.id}|crashloop`) ? "error" : "warning"));
  }
  for (const k of Object.keys(board) as (keyof typeof board)[]) board[k].sort((a, b) => (b.since ?? 0) - (a.since ?? 0));
  counts.recent = board.recent.length;
  return { problems, board, counts };
}
