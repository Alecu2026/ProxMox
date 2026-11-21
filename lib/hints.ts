// Indicii în limbaj simplu: ce înseamnă o alertă și ce poți face. (client + server)
export function hintFor(rule: string): string | null {
  const r = rule.split(":")[0];
  switch (r) {
    case "down":
      return "Mașina s-a oprit fără să fi fost oprită din Proxmox. Pornește-o din Proxmox (Start) și verifică log-urile de sistem. Dacă a fost oprită intenționat, apasă „Recunoaște”.";
    case "disk":
      return "Eliberează spațiu (log-uri vechi, cache, backup-uri, fișiere temporare) sau extinde discul din Proxmox → Hardware → Resize disk, apoi extinde partiția în VM.";
    case "cpu":
      return "Verifică în VM ce proces consumă (htop / top). Dacă încărcarea e normală, mărește numărul de vCPU sau ridică pragul din „Praguri”.";
    case "mem":
      return "Verifică procesele care folosesc multă memorie sau mărește RAM-ul alocat mașinii în Proxmox → Hardware → Memory.";
    case "agent":
      return "Instalează și pornește agentul în VM: „apt install qemu-guest-agent && systemctl enable --now qemu-guest-agent”, apoi activează „QEMU Guest Agent” în Options.";
    case "node-offline":
      return "Verifică alimentarea, cablul de rețea și dacă nodul pornește. Mașinile de pe el apar ca „necunoscute” până revine.";
    case "unreachable":
      return "Verifică adresa și portul (8006), că serverul Proxmox e pornit, și că token-ul API din PROXMOX_SERVERS e corect și neexpirat.";
    case "missing":
      return "Resursa nu mai apare în Proxmox (ștearsă sau mutată). Alerta dispare singură după 24 de ore.";
    case "task":
      return "Deschide „detalii” din jurnal ca să vezi ultimele linii din log-ul task-ului Proxmox.";
    default:
      return null;
  }
}
