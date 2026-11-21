#!/usr/bin/env bash
#
# Proxmox Monitor — instalează dashboard-ul pe o MAȘINĂ VIRTUALĂ (Debian / Ubuntu).
#
# Pașii: copiezi proiectul pe VM (git clone / scp), apoi, ca root:
#     sudo bash scripts/vm/install-dashboard.sh
#
# Ce face:
#   Node.js 22 (dacă lipsește) → utilizator de sistem „pvmon” → .env.local (interactiv) → npm ci → prisma db push → build
#   → serviciu systemd „pvmon” (pornește la boot, repornește singur) → firewall ufw → opțional HTTPS cu Caddy.
#
# Opțiuni:
#   --dir /opt/proxmox-monitor   unde se instalează (implicit /opt/proxmox-monitor)
#   --port 3000                  portul aplicației (implicit 3000)
#   --domain monitor.exemplu.ro  pune Caddy în față cu HTTPS automat (domeniul trebuie să arate spre acest VM; porturi 80/443)
#   --user pvmon                 utilizatorul de sistem sub care rulează (implicit pvmon)
#   --update                     actualizează o instalare existentă (copiază codul, npm ci, build, repornește); păstrează .env.local
#   --uninstall                  oprește și șterge serviciul (nu șterge directorul, utilizatorul sau baza de date)
#   --dry-run                    arată ce ar face, fără să execute
#   -h, --help                   acest ajutor
#
# Variabile de mediu pentru instalare fără întrebări:
#   PVMON_DATABASE_URL  PVMON_ADMIN_EMAIL  PVMON_ADMIN_PASSWORD  PVMON_PROXMOX_SERVERS
#
set -Eeuo pipefail

DIR="/opt/proxmox-monitor"
PORT="3000"
DOMAIN=""
APP_USER="pvmon"
MODE="install"
DRY_RUN=0

if [ -t 1 ]; then G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; B=$'\033[1m'; N=$'\033[0m'; else G=""; Y=""; R=""; B=""; N=""; fi
ok()   { printf '%s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$*"; }
err()  { printf '%s✘%s %s\n' "$R" "$N" "$*" >&2; }
step() { printf '\n%s== %s%s\n' "$B" "$*" "$N"; }
run()  { if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi; }
die()  { err "$*"; exit 1; }
usage() { awk 'NR>1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "$0"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir cere o cale}"; shift ;;
    --port) PORT="${2:?--port cere un număr}"; shift ;;
    --domain) DOMAIN="${2:?--domain cere un nume de domeniu}"; shift ;;
    --user) APP_USER="${2:?--user cere un nume}"; shift ;;
    --update) MODE="update" ;;
    --uninstall) MODE="uninstall" ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) err "Opțiune necunoscută: $1"; usage; exit 2 ;;
  esac
  shift
done

[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "Port invalid: $PORT"
[[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "Nume de utilizator invalid: $APP_USER"
[[ "$DIR" = /* ]] || die "--dir trebuie să fie o cale absolută"
[ -z "$DOMAIN" ] || [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "Domeniu invalid: $DOMAIN"

if [ "$(id -u)" -ne 0 ]; then
  if [ "$DRY_RUN" = 1 ]; then warn "nu rulezi ca root (în dry-run nu contează)"; else die "Rulează ca root: sudo bash $0"; fi
fi

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOME_DIR="/var/lib/${APP_USER}"
BIND_HOST="0.0.0.0"
[ -n "$DOMAIN" ] && BIND_HOST="127.0.0.1" # cu HTTPS, aplicația ascultă doar local; Caddy e singura intrare

as_app() { run runuser -u "$APP_USER" -- env HOME="$HOME_DIR" "$@"; }

# ───────────────────────── dezinstalare ─────────────────────────
if [ "$MODE" = "uninstall" ]; then
  step "Dezinstalare serviciu"
  run systemctl disable --now pvmon.service 2>/dev/null || true
  run rm -f /etc/systemd/system/pvmon.service
  run systemctl daemon-reload
  ok "Serviciul „pvmon” a fost eliminat."
  warn "Directorul $DIR, utilizatorul $APP_USER și datele din baza de date NU au fost șterse (șterge-le manual dacă vrei)."
  [ -f /etc/caddy/Caddyfile ] && warn "Dacă ai folosit --domain, scoate manual blocul din /etc/caddy/Caddyfile."
  exit 0
fi

# ───────────────────────── verificări ─────────────────────────
[ -f "$SRC/package.json" ] && [ -f "$SRC/prisma/schema.prisma" ] || die "Nu găsesc proiectul în $SRC (lipsesc package.json / prisma/schema.prisma). Rulează scriptul din copia proiectului."
command -v apt-get >/dev/null 2>&1 || die "Scriptul suportă Debian/Ubuntu (apt). Pe alte distribuții instalează manual Node 20.9+ și urmează README.md."

# valorile din .env.local sunt puse între ghilimele simple: interzicem caracterele care le-ar strica
safe_value() { case "$2" in *"'"*|*'$'*|*'\'*|*$'\n'*) die "$1 conține caractere nepermise ( ' \$ \\ sau rând nou ). Folosește alt text." ;; esac; }

# ───────────────────────── 1. Node.js ─────────────────────────
step "1/7  Node.js"
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)'; }
if node_ok; then
  ok "Node $(node -v) este potrivit"
else
  warn "Node 20.9+ lipsește — instalez Node 22 din NodeSource"
  run apt-get update -qq
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates gnupg rsync openssl
  if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] curl -fsSL https://deb.nodesource.com/setup_22.x | bash -\n'; else curl -fsSL https://deb.nodesource.com/setup_22.x | bash -; fi
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
fi
command -v rsync >/dev/null 2>&1 || run env DEBIAN_FRONTEND=noninteractive apt-get install -y rsync
command -v openssl >/dev/null 2>&1 || run env DEBIAN_FRONTEND=noninteractive apt-get install -y openssl
NODE_BIN="$(command -v node || echo /usr/bin/node)"

# ───────────────────────── 2. utilizator + cod ─────────────────────────
step "2/7  Utilizator și fișiere în $DIR"
if ! id "$APP_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$HOME_DIR" --create-home --shell /usr/sbin/nologin "$APP_USER"
  ok "utilizator creat: $APP_USER"
else
  ok "utilizatorul $APP_USER există"
fi
run mkdir -p "$DIR"
if [ "$SRC" != "$DIR" ]; then
  run rsync -a --delete --exclude node_modules --exclude .next --exclude .git --exclude '.env*' --exclude '.home' "$SRC"/ "$DIR"/
  ok "cod copiat din $SRC"
else
  ok "rulezi deja din $DIR"
fi
run chown -R "$APP_USER":"$APP_USER" "$DIR"

# ───────────────────────── 3. configurare ─────────────────────────
step "3/7  Configurare (.env.local)"
ENV_FILE="$DIR/.env.local"
if [ -f "$ENV_FILE" ]; then
  ok ".env.local există — îl păstrez neschimbat"
elif [ "$MODE" = "update" ]; then
  die "Nu găsesc $ENV_FILE. Rulează întâi o instalare completă (fără --update)."
else
  ask() { # ask VAR "întrebare" [implicit]
    local var="$1" q="$2" def="${3:-}" val=""
    val="${!var:-}"
    if [ -z "$val" ] && [ -t 0 ]; then read -r -p "$q${def:+ [$def]}: " val; fi
    printf -v "$var" '%s' "${val:-$def}"
  }
  PVMON_DATABASE_URL="${PVMON_DATABASE_URL:-}"; PVMON_ADMIN_EMAIL="${PVMON_ADMIN_EMAIL:-}"; PVMON_ADMIN_PASSWORD="${PVMON_ADMIN_PASSWORD:-}"; PVMON_PROXMOX_SERVERS="${PVMON_PROXMOX_SERVERS:-}"
  printf '\nCompletează configurarea (Enter = implicit). Valorile se salvează în %s (permisiuni 600).\n' "$ENV_FILE"
  ask PVMON_DATABASE_URL "MongoDB DATABASE_URL (gol = fără bază de date, doar memorie)"
  ask PVMON_ADMIN_EMAIL "Email administrator" "admin@exemplu.ro"
  if [ -z "$PVMON_ADMIN_PASSWORD" ] && [ -t 0 ]; then read -r -s -p "Parolă administrator (gol = generez una): " PVMON_ADMIN_PASSWORD; printf '\n'; fi
  GENERATED_PW=0
  if [ -z "$PVMON_ADMIN_PASSWORD" ]; then PVMON_ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 16 || true)"; GENERATED_PW=1; fi
  ask PVMON_PROXMOX_SERVERS "PROXMOX_SERVERS (linia JSON generată de scripts/proxmox/setup-token.sh; gol = mod DEMO)"
  safe_value "DATABASE_URL" "$PVMON_DATABASE_URL"
  safe_value "Email" "$PVMON_ADMIN_EMAIL"
  safe_value "Parola" "$PVMON_ADMIN_PASSWORD"
  safe_value "PROXMOX_SERVERS" "$PVMON_PROXMOX_SERVERS"
  [ ${#PVMON_ADMIN_PASSWORD} -ge 8 ] || die "Parola trebuie să aibă minimum 8 caractere."
  SECRET="$(openssl rand -hex 32)"
  if [ "$DRY_RUN" = 1 ]; then
    printf '  [dry-run] scrie %s (DATABASE_URL, AUTH_SECRET=<generat>, SEED_USER_*, PROXMOX_SERVERS)\n' "$ENV_FILE"
  else
    umask 077
    {
      echo "# Generat de install-dashboard.sh"
      [ -n "$PVMON_DATABASE_URL" ] && echo "DATABASE_URL='$PVMON_DATABASE_URL'"
      echo "AUTH_SECRET=$SECRET"
      echo "SEED_USER_EMAIL='$PVMON_ADMIN_EMAIL'"
      echo "SEED_USER_PASSWORD='$PVMON_ADMIN_PASSWORD'"
      [ -n "$PVMON_PROXMOX_SERVERS" ] && echo "PROXMOX_SERVERS='$PVMON_PROXMOX_SERVERS'"
    } > "$ENV_FILE"
    chown "$APP_USER":"$APP_USER" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
  fi
  ok ".env.local creat"
  [ "$GENERATED_PW" = 1 ] && warn "Parola generată pentru $PVMON_ADMIN_EMAIL: ${B}$PVMON_ADMIN_PASSWORD${N} (nu se mai afișează; poți schimba SEED_USER_PASSWORD doar înainte de prima pornire)"
  [ -n "$PVMON_PROXMOX_SERVERS" ] || warn "Fără PROXMOX_SERVERS aplicația pornește în mod DEMO (date simulate)."
fi

# ───────────────────────── 4. dependențe + build ─────────────────────────
step "4/7  Dependențe, bază de date și build (poate dura câteva minute; are nevoie de internet)"
as_app bash -c "cd '$DIR' && npm ci --no-audit --no-fund"
if [ "$DRY_RUN" = 1 ] || grep -q '^DATABASE_URL=' "$ENV_FILE" 2>/dev/null; then
  as_app bash -c "cd '$DIR' && node scripts/prisma.mjs db push --skip-generate"
  ok "schema Prisma aplicată (doar adaugă colecții pvmon_*)"
else
  warn "fără DATABASE_URL: sar peste prisma db push"
fi
as_app bash -c "cd '$DIR' && npm run build"
ok "build terminat"

# ───────────────────────── 5. serviciu systemd ─────────────────────────
step "5/7  Serviciu systemd"
UNIT=/etc/systemd/system/pvmon.service
UNIT_BODY="[Unit]
Description=Proxmox Monitor
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$DIR
Environment=NODE_ENV=production
Environment=HOME=$HOME_DIR
ExecStart=$NODE_BIN $DIR/node_modules/next/dist/bin/next start -p $PORT -H $BIND_HOST
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=$DIR $HOME_DIR

[Install]
WantedBy=multi-user.target"
if [ "$DRY_RUN" = 1 ]; then
  printf '  [dry-run] scrie %s:\n%s\n' "$UNIT" "$UNIT_BODY" | sed 's/^/    /'
else
  printf '%s\n' "$UNIT_BODY" > "$UNIT"
fi
run systemctl daemon-reload
run systemctl enable pvmon.service
run systemctl restart pvmon.service
ok "serviciul pvmon pornit (ascultă pe $BIND_HOST:$PORT)"

# ───────────────────────── 6. firewall / HTTPS ─────────────────────────
step "6/7  Firewall și HTTPS"
if [ -n "$DOMAIN" ]; then
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y caddy
  if [ "$DRY_RUN" = 1 ]; then
    printf '  [dry-run] adaugă în /etc/caddy/Caddyfile: %s { reverse_proxy 127.0.0.1:%s }\n' "$DOMAIN" "$PORT"
  else
    [ -f /etc/caddy/Caddyfile ] && cp -n /etc/caddy/Caddyfile /etc/caddy/Caddyfile.pvmon.bak
    if ! grep -q "^$DOMAIN {" /etc/caddy/Caddyfile 2>/dev/null; then
      printf '\n%s {\n\tencode zstd gzip\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT" >> /etc/caddy/Caddyfile
    fi
    systemctl reload caddy || systemctl restart caddy
  fi
  command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active' && { run ufw allow 80/tcp; run ufw allow 443/tcp; ok "ufw: 80 și 443 deschise"; }
  ok "HTTPS prin Caddy pentru https://$DOMAIN (certificatul se obține automat; DNS-ul trebuie să arate spre acest VM)"
elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
  run ufw allow "$PORT"/tcp
  ok "ufw: portul $PORT deschis"
else
  ok "ufw inactiv — nu modific firewall-ul"
fi

# ───────────────────────── 7. verificare ─────────────────────────
step "7/7  Verificare"
if [ "$DRY_RUN" = 1 ]; then
  ok "dry-run terminat — nu s-a modificat nimic"
  exit 0
fi
UP=0
for _ in $(seq 1 40); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/login" 2>/dev/null; then UP=1; break; fi
  sleep 1
done
IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
if [ "$UP" = 1 ]; then
  ok "Dashboard-ul răspunde."
  if [ -n "$DOMAIN" ]; then printf '\n  Deschide: %shttps://%s%s\n' "$B" "$DOMAIN" "$N"; else printf '\n  Deschide: %shttp://%s:%s%s\n' "$B" "${IP:-IP-ul-acestui-VM}" "$PORT" "$N"; fi
  printf '  Jurnal serviciu:  journalctl -u pvmon -f\n  Actualizare:      sudo bash scripts/vm/install-dashboard.sh --update\n'
else
  err "Serviciul nu răspunde în 40 de secunde. Vezi: journalctl -u pvmon -n 50 --no-pager"
  exit 1
fi
