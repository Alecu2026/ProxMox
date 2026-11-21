#!/usr/bin/env bash
#
# Proxmox Monitor — pregătește o MAȘINĂ VIRTUALĂ LINUX monitorizată.
#
# Rulează ÎN interiorul VM-ului, ca root:
#     sudo bash prepare-guest.sh
#
# Ce face (idempotent — poate fi rulat de câte ori vrei):
#   1. instalează și pornește QEMU guest agent  → dashboard-ul vede discul din interior, poate rula curățări/comenzi
#   2. face jurnalul systemd persistent și îi pune o limită  → "Erori de la pornirea anterioară" funcționează, jurnalul nu umple discul
#   3. activează logrotate
#   4. instalează o curățare săptămânală sigură (cache pachete, /tmp vechi, log-uri arhivate vechi)
#   5. opțional: repornire automată după kernel panic
#
# Opțiuni:
#   --check                 doar verifică starea (nu modifică nimic); cod de ieșire 1 dacă ceva critic lipsește
#   --dry-run               arată ce ar face, fără să execute
#   --no-cleanup            nu instala curățarea săptămânală
#   --journal-max 500M      limita jurnalului systemd (implicit 500M)
#   --journal-days 14       păstrează jurnalul cel mult atâtea zile (implicit 14)
#   --auto-reboot-on-panic  la kernel panic repornește după 10 secunde (ajută la recuperare automată)
#   -h, --help              acest ajutor
#
set -Eeuo pipefail

JOURNAL_MAX="500M"
JOURNAL_DAYS="14"
DO_CLEANUP=1
PANIC_REBOOT=0
DRY_RUN=0
MODE="setup"

if [ -t 1 ]; then G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; B=$'\033[1m'; N=$'\033[0m'; else G=""; Y=""; R=""; B=""; N=""; fi
ok()   { printf '%s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$*"; }
err()  { printf '%s✘%s %s\n' "$R" "$N" "$*" >&2; }
step() { printf '\n%s== %s%s\n' "$B" "$*" "$N"; }
run()  { if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi; }
usage() { awk 'NR>1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "$0"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check" ;;
    --dry-run) DRY_RUN=1 ;;
    --no-cleanup) DO_CLEANUP=0 ;;
    --auto-reboot-on-panic) PANIC_REBOOT=1 ;;
    --journal-max) JOURNAL_MAX="${2:?--journal-max cere o valoare, ex. 500M}"; shift ;;
    --journal-days) JOURNAL_DAYS="${2:?--journal-days cere un număr}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "Opțiune necunoscută: $1"; usage; exit 2 ;;
  esac
  shift
done

if ! [[ "$JOURNAL_MAX" =~ ^[0-9]+[KMGkmg]?$ ]]; then err "--journal-max invalid: $JOURNAL_MAX (ex. 500M)"; exit 2; fi
if ! [[ "$JOURNAL_DAYS" =~ ^[0-9]+$ ]]; then err "--journal-days invalid: $JOURNAL_DAYS"; exit 2; fi

have_systemd() { [ -d /run/systemd/system ]; }

# ───────────────────────── verificare ─────────────────────────
do_check() {
  local rc=0
  step "Verificare mașină virtuală"
  if command -v qemu-ga >/dev/null 2>&1 || [ -x /usr/sbin/qemu-ga ] || [ -x /usr/bin/qemu-ga ]; then ok "qemu-guest-agent este instalat"; else err "qemu-guest-agent NU este instalat"; rc=1; fi
  if have_systemd && systemctl is-active --quiet qemu-guest-agent 2>/dev/null; then ok "serviciul qemu-guest-agent rulează"; else err "serviciul qemu-guest-agent NU rulează"; rc=1; fi
  if [ -e /dev/virtio-ports/org.qemu.guest_agent.0 ]; then
    ok "canalul virtio către Proxmox există"
  else
    err "canalul virtio lipsește: în Proxmox activează VM → Options → QEMU Guest Agent = Enabled, apoi OPREȘTE COMPLET și PORNEȘTE VM-ul"
    rc=1
  fi
  if [ -d /var/log/journal ] && [ -f /etc/systemd/journald.conf.d/99-pvmon.conf ]; then ok "jurnal systemd persistent, cu limită"; else warn "jurnalul nu e persistent/limitat (rulează scriptul fără --check)"; fi
  if have_systemd && systemctl is-enabled --quiet pvmon-cleanup.timer 2>/dev/null; then ok "curățarea săptămânală este activă"; else warn "curățarea săptămânală nu e instalată (opțional)"; fi
  printf '\n  Spațiu pe disc:\n'; df -hT -x tmpfs -x devtmpfs -x squashfs 2>/dev/null | sed 's/^/    /' || true
  if [ "$rc" = 0 ]; then printf '\n%sTotul necesar pentru Proxmox Monitor este în regulă.%s\n' "$G" "$N"; else printf '\n%sExistă probleme critice (vezi mai sus).%s\n' "$R" "$N"; fi
  return "$rc"
}

if [ "$MODE" = "check" ]; then do_check; exit $?; fi

# ───────────────────────── pregătire ─────────────────────────
if [ "$(id -u)" -ne 0 ]; then
  if [ "$DRY_RUN" = 1 ]; then warn "nu rulezi ca root (în dry-run nu contează)"; else err "Rulează ca root: sudo bash $0"; exit 1; fi
fi

PM=""
for pm in apt-get dnf yum zypper; do command -v "$pm" >/dev/null 2>&1 && { PM="$pm"; break; }; done
[ -n "$PM" ] || { err "Nu găsesc apt/dnf/yum/zypper. Instalează manual pachetul qemu-guest-agent și rulează scriptul cu --check."; exit 1; }

pkg_install() {
  case "$PM" in
    apt-get) run env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@" ;;
    dnf|yum) run "$PM" install -y "$@" ;;
    zypper)  run zypper --non-interactive install "$@" ;;
  esac
}

# scrie un fișier doar dacă s-a schimbat (conținutul vine pe stdin); întoarce 0 dacă a modificat ceva
write_file() {
  local path="$1" mode="${2:-644}" new
  new="$(cat)"
  if [ -f "$path" ] && [ "$(cat "$path")" = "$new" ]; then ok "$path (neschimbat)"; return 1; fi
  if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] scrie %s\n' "$path"; return 0; fi
  mkdir -p "$(dirname "$path")"
  printf '%s\n' "$new" > "$path"
  chmod "$mode" "$path"
  ok "scris $path"
  return 0
}

# 1 ─ QEMU guest agent
step "1/5  QEMU guest agent"
[ "$PM" = "apt-get" ] && run apt-get update -qq
pkg_install qemu-guest-agent
if have_systemd; then
  run systemctl daemon-reload
  # pe Debian/Ubuntu unitatea e „static” (pornește prin udev când există canalul virtio); enable poate avertiza — e normal
  run systemctl enable --now qemu-guest-agent 2>/dev/null || run systemctl start qemu-guest-agent || warn "nu am putut porni qemu-guest-agent (probabil lipsește canalul virtio — vezi mai jos)"
else
  warn "systemd nu rulează: pornește manual qemu-ga"
fi
if [ -e /dev/virtio-ports/org.qemu.guest_agent.0 ]; then
  ok "canalul virtio către Proxmox există"
else
  warn "canalul virtio lipsește. În Proxmox: VM → Options → QEMU Guest Agent = Enabled, apoi OPREȘTE COMPLET VM-ul și pornește-l din nou (o repornire din interior nu aplică opțiunea)."
fi

# 2 ─ jurnal systemd persistent + limitat
step "2/5  Jurnal systemd (persistent, limitat la ${JOURNAL_MAX} / ${JOURNAL_DAYS} zile)"
if have_systemd; then
  run mkdir -p /var/log/journal
  if write_file /etc/systemd/journald.conf.d/99-pvmon.conf 644 <<EOF
# Gestionat de Proxmox Monitor (prepare-guest.sh)
[Journal]
Storage=persistent
SystemMaxUse=${JOURNAL_MAX}
MaxRetentionSec=${JOURNAL_DAYS}day
EOF
  then
    run systemctl restart systemd-journald
    run journalctl --flush || true
  fi
else
  warn "systemd lipsește — sar peste jurnal"
fi

# 3 ─ logrotate
step "3/5  logrotate"
command -v logrotate >/dev/null 2>&1 || pkg_install logrotate
if have_systemd && systemctl list-unit-files logrotate.timer >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^logrotate.timer'; then
  run systemctl enable --now logrotate.timer || true
  ok "logrotate.timer activ"
else
  ok "logrotate rulează prin cron (implicit pe această distribuție)"
fi

# 4 ─ curățare săptămânală
step "4/5  Curățare săptămânală"
if [ "$DO_CLEANUP" = 1 ] && have_systemd; then
  write_file /usr/local/sbin/pvmon-cleanup.sh 755 <<'EOF' || true
#!/bin/sh
# Curățare sigură, rulată săptămânal de pvmon-cleanup.timer. Nu atinge datele aplicațiilor.
journalctl --vacuum-time=14d >/dev/null 2>&1
command -v apt-get >/dev/null 2>&1 && apt-get clean
command -v dnf >/dev/null 2>&1 && dnf clean all >/dev/null 2>&1
command -v yum >/dev/null 2>&1 && ! command -v dnf >/dev/null 2>&1 && yum clean all >/dev/null 2>&1
find /tmp -xdev -type f -atime +14 -delete 2>/dev/null
find /var/tmp -xdev -type f -atime +30 -delete 2>/dev/null
find /var/log -xdev -type f \( -name '*.gz' -o -name '*.xz' -o -name '*.[0-9]' -o -name '*.old' \) -mtime +30 -delete 2>/dev/null
exit 0
EOF
  write_file /etc/systemd/system/pvmon-cleanup.service 644 <<'EOF' || true
[Unit]
Description=Proxmox Monitor - curatare sigura

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/pvmon-cleanup.sh
Nice=10
IOSchedulingClass=idle
EOF
  write_file /etc/systemd/system/pvmon-cleanup.timer 644 <<'EOF' || true
[Unit]
Description=Proxmox Monitor - curatare saptamanala

[Timer]
OnCalendar=weekly
Persistent=true
RandomizedDelaySec=1h

[Install]
WantedBy=timers.target
EOF
  run systemctl daemon-reload
  run systemctl enable --now pvmon-cleanup.timer
else
  ok "curățarea săptămânală a fost omisă"
fi

# 5 ─ repornire automată la kernel panic (opțional)
step "5/5  Kernel panic"
if [ "$PANIC_REBOOT" = 1 ]; then
  if write_file /etc/sysctl.d/99-pvmon.conf 644 <<'EOF'
# Gestionat de Proxmox Monitor: după un kernel panic, repornește după 10 secunde
kernel.panic = 10
EOF
  then run sysctl --system >/dev/null; fi
else
  ok "omis (activează cu --auto-reboot-on-panic dacă vrei repornire automată după un kernel panic)"
fi

step "Rezumat"
if [ "$DRY_RUN" = 1 ]; then
  ok "dry-run terminat — nu s-a modificat nimic"
else
  do_check || true
fi
