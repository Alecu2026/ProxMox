#!/usr/bin/env bash
#
# Proxmox Monitor — creează utilizatorul și token-ul API pe SERVERUL PROXMOX și îți dă linia gata de lipit în .env.local.
#
# Rulează pe nodul Proxmox (shell), ca root:
#     bash setup-token.sh                 # doar citire (recomandat pentru început)
#     bash setup-token.sh --actions       # + pornire/oprire/comenzi în VM (rol PVEVMAdmin)
#
# Ce face:
#   • utilizator „monitor@pve” (fără parolă; se folosește doar prin token)
#   • token „dash” cu Privilege Separation (drepturile token-ului sunt separate și limitate)
#   • drepturi pe „/”:  PVEAuditor (citire)   sau   PVEAuditor + PVEVMAdmin (cu --actions)
#   • afișează linia PROXMOX_SERVERS cu secretul token-ului (se arată O SINGURĂ DATĂ)
#
# Opțiuni:
#   --actions            permite pornire/oprire/repornire și comenzi în VM (adaugă rolul PVEVMAdmin)
#   --user monitor@pve   utilizatorul (implicit monitor@pve; trebuie să fie din realm-ul „pve”)
#   --token dash         numele token-ului (implicit dash)
#   --name pve1          numele afișat în dashboard (implicit hostname-ul)
#   --url https://IP:8006  adresa pe care o folosește dashboard-ul (implicit se detectează)
#   --secure-tls         pune "insecureTls": false (dacă ai certificat valid)
#   --rotate             dacă token-ul există, îl șterge și creează unul nou
#   --out fișier         scrie și linia într-un fișier (permisiuni 600)
#   --dry-run            arată ce ar face, fără să execute
#   -h, --help           acest ajutor
#
set -Eeuo pipefail

USERID="monitor@pve"
TOKEN="dash"
NAME=""
URL=""
ACTIONS=0
SECURE_TLS=0
ROTATE=0
OUT=""
DRY_RUN=0

if [ -t 1 ]; then G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; B=$'\033[1m'; N=$'\033[0m'; else G=""; Y=""; R=""; B=""; N=""; fi
ok()   { printf '%s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$*"; }
err()  { printf '%s✘%s %s\n' "$R" "$N" "$*" >&2; }
die()  { err "$*"; exit 1; }
usage() { awk 'NR>1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "$0"; }
run()  { if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi; }

while [ $# -gt 0 ]; do
  case "$1" in
    --actions) ACTIONS=1 ;;
    --secure-tls) SECURE_TLS=1 ;;
    --rotate) ROTATE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --user) USERID="${2:?--user cere un utilizator, ex. monitor@pve}"; shift ;;
    --token) TOKEN="${2:?--token cere un nume}"; shift ;;
    --name) NAME="${2:?--name cere un nume}"; shift ;;
    --url) URL="${2:?--url cere o adresă, ex. https://192.168.1.10:8006}"; shift ;;
    --out) OUT="${2:?--out cere un fișier}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "Opțiune necunoscută: $1"; usage; exit 2 ;;
  esac
  shift
done

[[ "$USERID" =~ ^[A-Za-z0-9._-]+@pve$ ]] || die "Utilizatorul trebuie să fie din realm-ul pve, ex. monitor@pve (primit: $USERID)"
[[ "$TOKEN" =~ ^[A-Za-z0-9_-]+$ ]] || die "Nume de token invalid: $TOKEN (litere, cifre, - și _)"
[ -z "$NAME" ] || [[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]] || die "Nume invalid: $NAME"

if [ "$DRY_RUN" != 1 ]; then
  [ "$(id -u)" -eq 0 ] || die "Rulează ca root pe serverul Proxmox."
  command -v pveum >/dev/null 2>&1 || die "Nu găsesc comanda pveum — rulează scriptul pe un nod Proxmox VE."
fi

ROLES="PVEAuditor"
[ "$ACTIONS" = 1 ] && ROLES="PVEAuditor,PVEVMAdmin"
FULL_TOKEN="${USERID}!${TOKEN}"
[ -n "$NAME" ] || NAME="$(hostname -s 2>/dev/null || echo pve1)"
if [ -z "$URL" ]; then
  IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  [ -n "$IP" ] || warn "Nu am putut detecta IP-ul serverului; înlocuiește IP-SERVER în linia de mai jos (sau rulează cu --url)."
  URL="https://${IP:-IP-SERVER}:8006"
fi
[[ "$URL" =~ ^https?://[^[:space:]\"\']+$ ]] || die "Adresă invalidă: $URL"

printf '%sProxmox Monitor — configurare acces API%s\n' "$B" "$N"
printf '  utilizator: %s\n  token:      %s\n  drepturi:   %s pe /\n  adresă:     %s\n\n' "$USERID" "$FULL_TOKEN" "$ROLES" "$URL"

# 1 ─ utilizator
if [ "$DRY_RUN" = 1 ]; then USER_EXISTS=0; else USER_EXISTS=0; pveum user list --output-format json 2>/dev/null | tr -d '\n' | grep -q "\"userid\"[[:space:]]*:[[:space:]]*\"$USERID\"" && USER_EXISTS=1; fi
if [ "$USER_EXISTS" = 1 ]; then
  ok "utilizatorul $USERID există"
else
  run pveum user add "$USERID" --comment "Proxmox Monitor (dashboard)"
  ok "utilizator creat: $USERID"
fi

# 2 ─ drepturi pentru utilizator (drepturile efective ale token-ului = intersecția dintre utilizator și token)
run pveum acl modify / --users "$USERID" --roles "$ROLES" --propagate 1
ok "drepturi utilizator: $ROLES"

# 3 ─ token
TOKEN_EXISTS=0
if [ "$DRY_RUN" != 1 ]; then pveum user token list "$USERID" --output-format json 2>/dev/null | tr -d '\n' | grep -q "\"tokenid\"[[:space:]]*:[[:space:]]*\"$TOKEN\"" && TOKEN_EXISTS=1; fi
if [ "$TOKEN_EXISTS" = 1 ]; then
  if [ "$ROTATE" = 1 ]; then
    run pveum user token remove "$USERID" "$TOKEN"
    ok "token vechi șters (rotire)"
  else
    die "Token-ul $FULL_TOKEN există deja. Secretul nu se poate afișa a doua oară. Rulează cu --rotate ca să creezi unul nou (cel vechi va înceta să funcționeze)."
  fi
fi

if [ "$DRY_RUN" = 1 ]; then
  run pveum user token add "$USERID" "$TOKEN" --privsep 1 --output-format json
  SECRET="XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX"
else
  RAW="$(pveum user token add "$USERID" "$TOKEN" --privsep 1 --output-format json | tr -d '\n')"
  SECRET="$(printf '%s' "$RAW" | sed -n 's/.*"value"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  [ -n "$SECRET" ] || die "Nu am putut citi secretul token-ului din răspunsul pveum: $RAW"
fi
ok "token creat: $FULL_TOKEN"

# 4 ─ drepturi pentru token (necesare separat din cauza Privilege Separation)
run pveum acl modify / --tokens "$FULL_TOKEN" --roles "$ROLES" --propagate 1
ok "drepturi token: $ROLES"

# 5 ─ rezultat
TLS=true; [ "$SECURE_TLS" = 1 ] && TLS=false
ALLOW=false; [ "$ACTIONS" = 1 ] && ALLOW=true
LINE="PROXMOX_SERVERS='[{\"name\":\"${NAME}\",\"url\":\"${URL}\",\"tokenId\":\"${FULL_TOKEN}\",\"tokenSecret\":\"${SECRET}\",\"insecureTls\":${TLS},\"allowActions\":${ALLOW}}]'"

printf '\n%s──────── Lipește această linie în .env.local ────────%s\n%s\n%s─────────────────────────────────────────────────────%s\n' "$B" "$N" "$LINE" "$B" "$N"
if [ -n "$OUT" ]; then
  if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] scrie %s\n' "$OUT"; else ( umask 077; printf '%s\n' "$LINE" > "$OUT" ); ok "salvat în $OUT (permisiuni 600)"; fi
fi
warn "Secretul token-ului nu mai poate fi afișat din nou — salvează-l acum."
[ "$ACTIONS" = 1 ] && warn "Ai activat rolul PVEVMAdmin: dashboard-ul poate porni/opri VM-uri și rula comenzi în ele. Păstrează .env.local privat."
[ "$TLS" = true ] && warn "\"insecureTls\": true — certificatul self-signed al Proxmox nu e verificat (e normal în LAN). Cu certificat valid rulează cu --secure-tls."
[ "$DRY_RUN" = 1 ] && ok "dry-run terminat — nu s-a modificat nimic"
exit 0
