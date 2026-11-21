// Catalog de acțiuni (partajat server + client). Clientul trimite doar CHEIA; comanda reală e luată pe server din acest catalog.

export type PowerAction = "start" | "shutdown" | "stop" | "reboot";

export const POWER_LABEL: Record<PowerAction, { label: string; doing: string; confirm: string | null; danger: boolean }> = {
  start: { label: "Pornește", doing: "Se pornește…", confirm: null, danger: false },
  shutdown: { label: "Oprește (curat)", doing: "Se oprește…", confirm: "Trimite comanda de oprire sistemului de operare din VM (shutdown curat). Aplicațiile se închid normal.", danger: false },
  stop: { label: "Oprește forțat", doing: "Se oprește…", confirm: "Oprește mașina imediat, ca și cum ai scoate din priză. Poți pierde date nesalvate. Folosește asta doar dacă oprirea curată nu merge.", danger: true },
  reboot: { label: "Repornește", doing: "Se repornește…", confirm: "Repornește sistemul de operare din VM. Serviciile vor fi indisponibile câteva zeci de secunde.", danger: false },
};

export type Risk = "safe" | "low" | "medium";

export interface MaintenanceAction {
  key: string;
  title: string;
  description: string;
  /** comanda shell (Linux), arătată utilizatorului înainte de rulare */
  command: string;
  risk: Risk;
  /** dacă schimbă ceva pe disc; false = doar citește (raport) */
  frees: boolean;
  timeoutSec: number;
  /** comanda conține {arg} (nume de serviciu systemd, validat cu UNIT_RE) */
  arg?: boolean;
  /** nu apare în lista generală de întreținere (se folosește din probleme: „servicii eșuate”) */
  hidden?: boolean;
}

/** nume valid de unitate systemd (fără spații, ghilimele, $ sau alte caractere speciale) */
export const UNIT_RE = /^[A-Za-z0-9@_.:-]{1,120}$/;

export const MAINTENANCE: MaintenanceAction[] = [
  {
    key: "df",
    title: "Raport spațiu pe discuri",
    description: "Arată ocuparea fiecărei partiții. Nu modifică nimic.",
    command: "df -hT -x tmpfs -x devtmpfs -x squashfs",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "du-top",
    title: "Cele mai mari directoare",
    description: "Top 20 directoare după mărime (două niveluri), ca să știi ce ocupă spațiul. Nu modifică nimic; poate dura un minut.",
    command: "du -xh / --max-depth=2 2>/dev/null | sort -rh | head -20",
    risk: "safe", frees: false, timeoutSec: 120,
  },
  {
    key: "failed-services",
    title: "Servicii eșuate (systemd)",
    description: "Listează serviciile care au căzut în VM. Dacă apare ceva aici, acela e de obicei motivul pentru care o aplicație nu mai merge. Nu modifică nimic.",
    command: "systemctl --failed --no-pager",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "recent-errors",
    title: "Erori recente de sistem",
    description: "Ultimele 60 de mesaje de eroare din jurnal (journalctl). Arată ce s-a stricat chiar înainte de problemă. Nu modifică nimic.",
    command: "journalctl -p err -n 60 --no-pager",
    risk: "safe", frees: false, timeoutSec: 45,
  },
  {
    key: "prev-boot-errors",
    title: "Erori de la pornirea anterioară",
    description: "Ce s-a întâmplat înainte de ultima oprire/repornire (cădere, kernel panic, OOM). Funcționează doar dacă jurnalul e păstrat pe disc. Nu modifică nimic.",
    command: "journalctl -b -1 -p err -n 60 --no-pager",
    risk: "safe", frees: false, timeoutSec: 45,
  },
  {
    key: "oom-check",
    title: "A fost oprit ceva din lipsă de memorie (OOM)?",
    description: "Caută în jurnalul kernelului urme de „Out of memory / Killed process”. Nu modifică nimic.",
    command: "dmesg -T 2>/dev/null | grep -iE 'out of memory|killed process' | tail -20 || echo 'nicio urma de OOM-killer'",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "top-cpu",
    title: "Procese care consumă CPU",
    description: "Top 15 procese după utilizarea procesorului. Nu modifică nimic.",
    command: "ps aux --sort=-%cpu | head -15",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "top-mem",
    title: "Procese care consumă RAM",
    description: "Top 15 procese după memorie, plus memoria liberă. Atenție: „cache” din Linux e normal și se eliberează singur. Nu modifică nimic.",
    command: "free -h && echo && ps aux --sort=-%mem | head -15",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "big-files",
    title: "Fișiere foarte mari (peste 500 MB)",
    description: "Găsește cele mai mari fișiere de pe partiția rădăcină. Util când spațiul dispare fără motiv. Nu modifică nimic; poate dura.",
    command: "find / -xdev -type f -size +500M -exec ls -lh {} + 2>/dev/null | head -20",
    risk: "safe", frees: false, timeoutSec: 120,
  },
  {
    key: "inodes",
    title: "Utilizare inode-uri",
    description: "Un disc poate fi „plin” și când ai spațiu liber, dacă s-au terminat inode-urile (milioane de fișiere mici). Nu modifică nimic.",
    command: "df -i -x tmpfs -x devtmpfs -x squashfs",
    risk: "safe", frees: false, timeoutSec: 30,
  },
  {
    key: "uptime",
    title: "Încărcare și timp de funcționare",
    description: "uptime + încărcarea medie (1/5/15 minute) față de numărul de nuclee. Nu modifică nimic.",
    command: "uptime && nproc",
    risk: "safe", frees: false, timeoutSec: 15,
  },
  {
    key: "svc-status",
    title: "Starea unui serviciu",
    description: "systemctl status pentru serviciul ales (doar citire).",
    command: "systemctl status {arg} --no-pager -l | head -40",
    risk: "safe", frees: false, timeoutSec: 30, arg: true, hidden: true,
  },
  {
    key: "svc-logs",
    title: "Jurnalul unui serviciu",
    description: "Ultimele 60 de linii din jurnalul serviciului ales (doar citire).",
    command: "journalctl -u {arg} -n 60 --no-pager",
    risk: "safe", frees: false, timeoutSec: 30, arg: true, hidden: true,
  },
  {
    key: "svc-restart",
    title: "Repornește un serviciu",
    description: "systemctl restart pentru serviciul ales, apoi verifică dacă e activ. Serviciul e indisponibil câteva secunde.",
    command: "systemctl restart {arg} && systemctl is-active {arg}",
    risk: "medium", frees: false, timeoutSec: 90, arg: true, hidden: true,
  },
  {
    key: "journal-vacuum",
    title: "Curăță jurnalul systemd (păstrează 7 zile)",
    description: "Șterge intrările mai vechi de 7 zile din journalctl. Log-urile recente rămân.",
    command: "journalctl --vacuum-time=7d",
    risk: "low", frees: true, timeoutSec: 60,
  },
  {
    key: "old-logs",
    title: "Șterge log-uri vechi arhivate (/var/log)",
    description: "Șterge din /var/log fișierele arhivate (.gz, .1, .2 …) mai vechi de 7 zile. Log-urile active nu se ating.",
    command: "find /var/log -type f \\( -name '*.gz' -o -name '*.xz' -o -name '*.[0-9]' -o -name '*.old' \\) -mtime +7 -print -delete",
    risk: "low", frees: true, timeoutSec: 60,
  },
  {
    key: "logrotate",
    title: "Rotește log-urile acum",
    description: "Rulează logrotate forțat: log-urile mari sunt arhivate și comprimate, iar fișierele active repornesc de la zero.",
    command: "logrotate -f /etc/logrotate.conf",
    risk: "low", frees: true, timeoutSec: 90,
  },
  {
    key: "apt-clean",
    title: "Curăță cache-ul de pachete (apt)",
    description: "Șterge pachetele .deb descărcate și păstrate în cache. Nu dezinstalează nimic.",
    command: "apt-get clean && echo 'cache apt golit'",
    risk: "safe", frees: true, timeoutSec: 60,
  },
  {
    key: "tmp-clean",
    title: "Șterge fișiere temporare vechi (/tmp)",
    description: "Șterge din /tmp fișierele neatinse de peste 7 zile.",
    command: "find /tmp -xdev -type f -atime +7 -print -delete",
    risk: "low", frees: true, timeoutSec: 60,
  },
  {
    key: "apt-autoremove",
    title: "Șterge pachete și nuclee vechi nefolosite",
    description: "Rulează „apt-get autoremove”: dezinstalează pachetele rămase orfane și nucleele Linux vechi. Eliberează de obicei sute de MB.",
    command: "apt-get autoremove -y",
    risk: "medium", frees: true, timeoutSec: 180,
  },
  {
    key: "docker-prune",
    title: "Docker: șterge imagini și cache nefolosite",
    description: "Rulează „docker system prune”: șterge containere oprite, rețele și imagini neutilizate. Nu atinge volumele. Rulează doar dacă ai Docker instalat.",
    command: "docker system prune -f",
    risk: "medium", frees: true, timeoutSec: 180,
  },
];

export const MAINTENANCE_BY_KEY = new Map(MAINTENANCE.map((m) => [m.key, m]));

/** Comanda finală pentru o acțiune din catalog (înlocuiește {arg} dacă e cazul). null = argument lipsă/invalid. */
export function buildCommand(m: MaintenanceAction, arg?: string): string | null {
  if (!m.arg) return m.command;
  if (!arg || !UNIT_RE.test(arg)) return null;
  return m.command.split("{arg}").join(arg);
}
export const MAX_CUSTOM_COMMAND = 600;

export interface ExecResult {
  exitcode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}

export type ExecOutcome = { ok: true; title: string; result: ExecResult } | { ok: false; error: string };
