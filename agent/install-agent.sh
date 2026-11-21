#!/usr/bin/env bash
#
# Proxmox Monitor — SCRIPT UNIC pentru această mașină Linux.
# Generat de dashboard pentru: @@SERVER@@
#
# E autonom (agentul e inclus în el). Pune-l pe mașină (scp / copy-paste) și rulează ca root:
#     sudo bash pvmon-install.sh
# sau, fără fișier:   curl -fsSL "@@SERVER@@/api/agent/install?code=…" | sudo bash
#
# Ce face (de la zero, într-un singur pas):
#   1. instalează curl/openssl/awk dacă lipsesc
#   2. instalează agentul (colectează date + execută comenzile trimise din butoanele dashboard-ului)
#   3. se înregistrează cu codul de unică folosință din acest script
#   4. pornește serviciul systemd „pvmon-agent” (pornește la boot, repornește singur)
#   5. pregătește mașina: jurnal systemd persistent și limitat, logrotate, curățare săptămânală sigură,
#      QEMU guest agent (doar dacă mașina e o VM QEMU/KVM)
#
# Opțiuni (variabile de mediu):
#   PVMON_ALLOW_CUSTOM=1   permite și comenzi personalizate (root) — implicit doar acțiunile fixe din catalog
#   PVMON_INSECURE=1       dashboard cu certificat HTTPS self-signed (nu verifica certificatul)
#   PVMON_NO_PREP=1        sare peste pasul 5 (doar agentul)
#
set -Eeuo pipefail

SERVER="@@SERVER@@"
CODE="@@CODE@@"
ALLOW_CUSTOM="${PVMON_ALLOW_CUSTOM:-0}"
INSECURE="${PVMON_INSECURE:-0}"
NO_PREP="${PVMON_NO_PREP:-0}"

if [ -t 1 ]; then G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; B=$'\033[1m'; N=$'\033[0m'; else G=""; Y=""; R=""; B=""; N=""; fi
ok()   { printf '%s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '%s✘%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
step() { printf '\n%s== %s%s\n' "$B" "$*" "$N"; }

[ "$(id -u)" -eq 0 ] || die "Rulează ca root: sudo bash $0"
[ "$(uname -s)" = Linux ] || die "Agentul funcționează doar pe Linux."
HAS_SYSTEMD=0; [ -d /run/systemd/system ] && HAS_SYSTEMD=1

CURL=(curl -fsS --max-time 60)
[ "$INSECURE" = 1 ] && { CURL+=(-k); warn "INSECURE=1: certificatul dashboard-ului nu va fi verificat (folosește doar în rețea de încredere)."; }

pkg_install() {
  if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif command -v dnf >/dev/null 2>&1; then dnf install -y "$@"
  elif command -v yum >/dev/null 2>&1; then yum install -y "$@"
  elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install "$@"
  else return 1; fi
}

# ───────────────────────── 1. dependențe ─────────────────────────
step "1/5  Dependențe"
need=()
for c in curl openssl awk base64 timeout; do command -v "$c" >/dev/null 2>&1 || need+=("$c"); done
if [ "${#need[@]}" -gt 0 ]; then
  warn "lipsesc: ${need[*]} — le instalez"
  command -v apt-get >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get update -qq || true
  pkg_install curl openssl gawk coreutils || die "Instalează manual: ${need[*]}"
fi
ok "curl, openssl, awk sunt disponibile"

# ───────────────────────── 2. agentul (inclus în acest script) ─────────────────────────
step "2/5  Agent"
install -d -m 755 /usr/local/lib /var/lib/pvmon-agent
cat > /usr/local/lib/pvmon-agent.sh.new <<'PVMON_AGENT_EOF'
@@AGENT@@
PVMON_AGENT_EOF
head -1 /usr/local/lib/pvmon-agent.sh.new | grep -q '^#!/usr/bin/env bash' || die "Agentul inclus pare corupt."
chmod 755 /usr/local/lib/pvmon-agent.sh.new
mv /usr/local/lib/pvmon-agent.sh.new /usr/local/lib/pvmon-agent.sh
ok "agent instalat: /usr/local/lib/pvmon-agent.sh (v$(/usr/local/lib/pvmon-agent.sh --version))"

# ───────────────────────── 3. înregistrare ─────────────────────────
step "3/5  Înregistrare în dashboard"
RESP="$("${CURL[@]}" -X POST -H 'Content-Type: application/json' -d "{\"code\":\"$CODE\"}" "$SERVER/api/agent/enroll")" || die "Înregistrarea a eșuat. Mașina ajunge la $SERVER? Codul a expirat sau a fost deja folosit? Generează un script nou din dashboard (Adaugă mașină)."
NAME="$(printf '%s\n' "$RESP" | sed -n 's/^NAME=//p' | head -1)"
TOKEN="$(printf '%s\n' "$RESP" | sed -n 's/^TOKEN=//p' | head -1)"
SIGN_KEY="$(printf '%s\n' "$RESP" | sed -n 's/^SIGN_KEY=//p' | head -1)"
[[ "$TOKEN" =~ ^[0-9a-f]{64}$ && "$SIGN_KEY" =~ ^[0-9a-f]{64}$ ]] || die "Răspuns neașteptat la înregistrare."
ok "mașina a fost înregistrată ca „$NAME”"

( umask 077
cat > /etc/pvmon-agent.conf <<EOF
# Gestionat de scriptul de instalare Proxmox Monitor
SERVER=$SERVER
NAME=$NAME
TOKEN=$TOKEN
SIGN_KEY=$SIGN_KEY
INTERVAL=10
ALLOW_CUSTOM=$ALLOW_CUSTOM
INSECURE=$INSECURE
EOF
)
chmod 600 /etc/pvmon-agent.conf
ok "configurare scrisă: /etc/pvmon-agent.conf (permisiuni 600)"
[ "$ALLOW_CUSTOM" = 1 ] && warn "Comenzile personalizate sunt PERMISE (ALLOW_CUSTOM=1): cine controlează dashboard-ul poate rula comenzi ca root aici."

# ───────────────────────── 4. serviciu ─────────────────────────
step "4/5  Serviciu"
if [ "$HAS_SYSTEMD" = 1 ]; then
  cat > /etc/systemd/system/pvmon-agent.service <<'EOF'
[Unit]
Description=Proxmox Monitor agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/lib/pvmon-agent.sh
Restart=always
RestartSec=5
Nice=10

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now pvmon-agent.service
  sleep 3
  if systemctl is-active --quiet pvmon-agent.service; then ok "serviciul pvmon-agent rulează"; else warn "serviciul nu pare activ: journalctl -u pvmon-agent -n 30"; fi
else
  warn "systemd lipsește. Pornește manual: nohup /usr/local/lib/pvmon-agent.sh >/var/log/pvmon-agent.log 2>&1 &"
fi

# ───────────────────────── 5. pregătirea mașinii ─────────────────────────
step "5/5  Pregătirea mașinii"
if [ "$NO_PREP" = 1 ]; then
  ok "omis (PVMON_NO_PREP=1)"
elif [ "$HAS_SYSTEMD" != 1 ]; then
  ok "omis (fără systemd)"
else
  # jurnal systemd persistent și limitat: „erorile de la pornirea anterioară” funcționează, jurnalul nu umple discul
  mkdir -p /var/log/journal /etc/systemd/journald.conf.d
  if [ ! -f /etc/systemd/journald.conf.d/99-pvmon.conf ]; then
    printf '# Gestionat de Proxmox Monitor\n[Journal]\nStorage=persistent\nSystemMaxUse=500M\nMaxRetentionSec=14day\n' > /etc/systemd/journald.conf.d/99-pvmon.conf
    systemctl restart systemd-journald 2>/dev/null || true
    ok "jurnal systemd: persistent, maximum 500 MB / 14 zile"
  else ok "jurnal systemd: deja configurat"; fi

  # logrotate
  command -v logrotate >/dev/null 2>&1 || pkg_install logrotate >/dev/null 2>&1 || warn "nu am putut instala logrotate"
  systemctl list-unit-files 2>/dev/null | grep -q '^logrotate.timer' && systemctl enable --now logrotate.timer 2>/dev/null || true
  ok "logrotate verificat"

  # curățare săptămânală, sigură (nu atinge datele aplicațiilor)
  cat > /usr/local/sbin/pvmon-cleanup.sh <<'EOF'
#!/bin/sh
journalctl --vacuum-time=14d >/dev/null 2>&1
command -v apt-get >/dev/null 2>&1 && apt-get clean
command -v dnf >/dev/null 2>&1 && dnf clean all >/dev/null 2>&1
find /tmp -xdev -type f -atime +14 -delete 2>/dev/null
find /var/tmp -xdev -type f -atime +30 -delete 2>/dev/null
find /var/log -xdev -type f \( -name '*.gz' -o -name '*.xz' -o -name '*.[0-9]' -o -name '*.old' \) -mtime +30 -delete 2>/dev/null
exit 0
EOF
  chmod 755 /usr/local/sbin/pvmon-cleanup.sh
  printf '[Unit]\nDescription=Proxmox Monitor - curatare sigura\n\n[Service]\nType=oneshot\nExecStart=/usr/local/sbin/pvmon-cleanup.sh\nNice=10\n' > /etc/systemd/system/pvmon-cleanup.service
  printf '[Unit]\nDescription=Proxmox Monitor - curatare saptamanala\n\n[Timer]\nOnCalendar=weekly\nPersistent=true\nRandomizedDelaySec=1h\n\n[Install]\nWantedBy=timers.target\n' > /etc/systemd/system/pvmon-cleanup.timer
  systemctl daemon-reload
  systemctl enable --now pvmon-cleanup.timer 2>/dev/null || true
  ok "curățare săptămânală activă (cache pachete, /tmp vechi, log-uri arhivate vechi)"

  # QEMU guest agent doar pe VM-uri QEMU/KVM (ajută și dacă folosești Proxmox: oprire curată, citire disc)
  virt="$(systemd-detect-virt 2>/dev/null || true)"
  if [ "$virt" = kvm ] || [ "$virt" = qemu ] || [ -e /dev/virtio-ports/org.qemu.guest_agent.0 ]; then
    if ! command -v qemu-ga >/dev/null 2>&1 && [ ! -x /usr/sbin/qemu-ga ]; then pkg_install qemu-guest-agent >/dev/null 2>&1 || warn "nu am putut instala qemu-guest-agent"; fi
    systemctl enable --now qemu-guest-agent 2>/dev/null || systemctl start qemu-guest-agent 2>/dev/null || true
    ok "QEMU guest agent instalat (VM QEMU/KVM detectată)"
  else
    ok "QEMU guest agent: omis (nu e VM QEMU/KVM)"
  fi
fi

printf '\n%sGata.%s Mașina „%s” apare în dashboard în câteva secunde și o poți controla din butoanele lui.\n' "$B" "$N" "$NAME"
printf 'Verificare pe mașină:  /usr/local/lib/pvmon-agent.sh --check     Jurnal:  journalctl -u pvmon-agent -f\n'
