#!/usr/bin/env bash
#
# Proxmox Monitor — AGENT pentru o mașină Linux.
#
# Mașina doar TRIMITE date către dashboard (conexiuni pornite din mașină spre dashboard) și primește comenzi
# prin aceeași conexiune. Nu deschide niciun port. Se instalează cu linia generată din dashboard („Adaugă mașină”).
#
# Securitate:
#   • autentificare cu token (raport/poll/rezultat); tokenul nu dă dreptul de a trimite comenzi
#   • FIECARE comandă primită e semnată HMAC-SHA256 cu o cheie care nu circulă după înrolare; agentul verifică
#     semnătura, expirarea și că id-ul nu a mai fost folosit
#   • rulează doar acțiunile din catalogul de mai jos (comenzi fixe) — comenzi libere doar dacă ALLOW_CUSTOM=1
#
# Configurare: /etc/pvmon-agent.conf  (SERVER, TOKEN, SIGN_KEY, NAME, INTERVAL, ALLOW_CUSTOM, INSECURE)
# Opțiuni:  --once (afișează raportul și iese)   --check (verifică configurarea și conexiunea)   --version
#
set -u

VERSION="1.0.0"
CONF="${PVMON_CONF:-/etc/pvmon-agent.conf}"
PROC="${PVMON_PROC:-/proc}"
STATE_DIR="${PVMON_STATE:-/var/lib/pvmon-agent}"
OSREL="${PVMON_OSREL:-/etc/os-release}"

SERVER=""; TOKEN=""; SIGN_KEY=""; NAME=""; INTERVAL=10; ALLOW_CUSTOM=0; INSECURE=0

log() { printf '%s pvmon-agent: %s\n' "$(date '+%F %T')" "$*" >&2; }

# ───────────────────────── catalog de comenzi permise (generat de dashboard) ─────────────────────────
catalog() {
  cat <<'PVMON_CATALOG'
@@CATALOG@@
PVMON_CATALOG
}

# ───────────────────────── configurare ─────────────────────────
load_conf() {
  [ -r "$CONF" ] || { log "nu pot citi $CONF"; return 1; }
  local k v
  while IFS='=' read -r k v; do
    case "$k" in
      ''|'#'*) continue ;;
      SERVER|TOKEN|SIGN_KEY|NAME|INTERVAL|ALLOW_CUSTOM|INSECURE) v="${v%\"}"; v="${v#\"}"; printf -v "$k" '%s' "$v" ;;
    esac
  done < "$CONF"
  SERVER="${SERVER%/}"
  [[ "$INTERVAL" =~ ^[0-9]+$ ]] || INTERVAL=10
  [ "$INTERVAL" -ge 2 ] || INTERVAL=2
  [ -n "$SERVER" ] && [ -n "$TOKEN" ] && [ -n "$SIGN_KEY" ]
}

CURL_BASE=(-sS)
api() { # api <cale> <fișier-corp|-> <fișier-ieșire> [max-time]  → cod HTTP în $HTTP
  local path="$1" body="$2" out="$3" mt="${4:-20}"
  local args=("${CURL_BASE[@]}" --max-time "$mt" -o "$out" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" -X POST)
  [ "$body" = "-" ] || args+=(--data-binary "@$body")
  [ "$INSECURE" = 1 ] && args+=(-k)
  HTTP=$(curl "${args[@]}" "$SERVER$path" 2>/dev/null) || HTTP=000
}

# ───────────────────────── colectare ─────────────────────────
PREV_TOTAL=""; PREV_IDLE=""
read_cpu() {
  local _ u n s i w irq sirq st
  read -r _ u n s i w irq sirq st _ < "$PROC/stat" 2>/dev/null || return 1
  CUR_TOTAL=$(( u + n + s + i + w + irq + sirq + ${st:-0} )); CUR_IDLE=$(( i + w ))
}
cpu_percent() {
  read_cpu || { echo ""; return; }
  if [ -z "$PREV_TOTAL" ]; then PREV_TOTAL=$CUR_TOTAL; PREV_IDLE=$CUR_IDLE; sleep 1; read_cpu; fi
  local dt=$(( CUR_TOTAL - PREV_TOTAL )) di=$(( CUR_IDLE - PREV_IDLE ))
  PREV_TOTAL=$CUR_TOTAL; PREV_IDLE=$CUR_IDLE
  awk -v dt="$dt" -v di="$di" 'BEGIN { printf "%.1f", (dt > 0) ? 100 * (dt - di) / dt : 0 }'
}

LAST_LOG=""
collect_logs() {
  command -v journalctl >/dev/null 2>&1 || return 0
  local since="${LAST_LOG:-$(( $(date +%s) - 300 ))}" out line ts rest unit msg
  out=$(timeout 8 journalctl -p err -o short-unix --no-pager -q --since "@$since" 2>/dev/null | tail -n 20)
  LAST_LOG=$(( $(date +%s) - 1 ))
  [ -n "$out" ] || return 0
  while IFS= read -r line; do
    ts="${line%% *}"; rest="${line#* }"; rest="${rest#* }"
    unit="${rest%%:*}"; unit="${unit%%\[*}"; msg="${rest#*: }"
    [[ "$ts" =~ ^[0-9]+(\.[0-9]+)?$ ]] || continue
    printf 'log\t%s\t3\t%s\t%s\n' "$ts" "$unit" "$(printf '%s' "$msg" | head -c 300 | base64 | tr -d '\n')"
  done <<< "$out"
}

collect() {
  local cpus os kernel
  printf 'version\t%s\ninterval\t%s\nhostname\t%s\n' "$VERSION" "$INTERVAL" "$(hostname 2>/dev/null || echo unknown)"
  os=""; [ -r "$OSREL" ] && os=$(sed -n 's/^PRETTY_NAME=//p' "$OSREL" | head -1 | tr -d '"')
  printf 'os\t%s\nkernel\t%s\n' "$os" "$(uname -r 2>/dev/null)"
  [ -r "$PROC/stat" ] && printf 'boot\t%s\n' "$(awk '$1 == "btime" { print $2 }' "$PROC/stat")"
  cpus=$(grep -c '^processor' "$PROC/cpuinfo" 2>/dev/null || true); [ "${cpus:-0}" -ge 1 ] 2>/dev/null || cpus=$(nproc 2>/dev/null || echo 1)
  printf 'cpus\t%s\n' "$cpus"
  local cp; cp=$(cpu_percent); [ -n "$cp" ] && printf 'cpu\t%s\n' "$cp"
  [ -r "$PROC/loadavg" ] && printf 'load\t%s\n' "$(awk '{ print $1, $2, $3 }' "$PROC/loadavg")"
  [ -r "$PROC/meminfo" ] && awk '
      /^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 } /^MemFree:/ { f = $2 } /^Cached:/ { c = $2 } /^Buffers:/ { b = $2 }
      /^SwapTotal:/ { st = $2 } /^SwapFree:/ { sf = $2 }
      END { if (a == "") a = f + c + b; printf "mem\t%d %d %d %d\n", t * 1024, a * 1024, st * 1024, sf * 1024 }' "$PROC/meminfo"
  [ -r "$PROC/net/dev" ] && awk -F'[: ]+' 'NR > 2 && $2 !~ /^(lo|docker[0-9]*|veth.*|br-.*|virbr.*|tun.*|tap.*)$/ { rx += $3; tx += $11 } END { printf "net\t%.0f %.0f\n", rx, tx }' "$PROC/net/dev"
  [ -r "$PROC/diskstats" ] && awk '$3 ~ /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)$/ { r += $6; w += $10 } END { printf "disk\t%.0f %.0f\n", r * 512, w * 512 }' "$PROC/diskstats"
  if command -v df >/dev/null 2>&1; then
    df -P -T -B1 2>/dev/null | awk 'NR > 1 && $2 !~ /^(tmpfs|devtmpfs|squashfs|overlay|efivarfs|proc|sysfs|devpts|ramfs|iso9660|udf|cgroup.*|fuse.*)$/ && $7 !~ /^\/(snap|run|sys|proc|dev)/ {
        m = $7; for (i = 8; i <= NF; i++) m = m " " $i
        if (!seen[$1]++ && $3 > 0) printf "fs\t%s\t%s\t%s\t%s\n", m, $2, $3, $4 }'
  fi
  if command -v ps >/dev/null 2>&1; then
    ps -eo pid=,pcpu=,pmem=,comm= --sort=-pcpu 2>/dev/null | head -5 | awk '{ printf "proc\tcpu\t%s\t%s\t%s\t%s\n", $1, $2, $3, $4 }'
    ps -eo pid=,pcpu=,pmem=,comm= --sort=-pmem 2>/dev/null | head -5 | awk '{ printf "proc\tmem\t%s\t%s\t%s\t%s\n", $1, $2, $3, $4 }'
  fi
  if command -v systemctl >/dev/null 2>&1; then
    timeout 6 systemctl --failed --no-legend --plain 2>/dev/null | awk '{ print "failed\t" $1 }' | head -30
  fi
  [ -e /var/run/reboot-required ] && printf 'reboot\t1\n'
  printf 'caps\tcustom=%s\n' "$ALLOW_CUSTOM"
  collect_logs
}

# ───────────────────────── comenzi primite ─────────────────────────
b64() { base64 | tr -d '\n'; }

command_allowed() { # comanda trebuie să fie exact una din catalog (sau un șablon {arg} cu argument valid)
  local cmd="$1" key tmpl pre rest arg rebuilt
  while IFS=$'\t' read -r key tmpl; do
    [ -n "$tmpl" ] || continue
    if [ "$tmpl" = "$cmd" ]; then return 0; fi
    if [[ "$tmpl" == *"{arg}"* ]]; then
      pre="${tmpl%%\{arg\}*}"
      [[ "$cmd" == "$pre"* ]] || continue
      rest="${cmd#"$pre"}"
      arg="${rest%%[!A-Za-z0-9@_.:-]*}"
      [ -n "$arg" ] && [ "${#arg}" -le 120 ] || continue
      rebuilt="${tmpl//\{arg\}/$arg}"
      [ "$rebuilt" = "$cmd" ] && return 0
    fi
  done < <(catalog)
  return 1
}

# base64 „sigur pentru formular”: + / = devin - _ .  (serverul le transformă înapoi)
b64u() { base64 | tr -d '\n' | tr '+/=' '-_.'; }

post_result() { # id exit out_file err_file ms trunc
  local id="$1" ec="$2" of="$3" ef="$4" ms="$5" tr="$6" body resp
  body=$(mktemp); resp=$(mktemp)
  { printf 'id=%s&exit=%s&ms=%s&trunc=%s&out=' "$id" "$ec" "$ms" "$tr"; head -c 60000 "$of" | b64u; printf '&err='; head -c 20000 "$ef" | b64u; } > "$body"
  api /api/agent/result "$body" "$resp" 30
  [ "$HTTP" = 200 ] || log "rezultatul comenzii $id nu a fost acceptat (HTTP $HTTP)"
  rm -f "$body" "$resp"
}

reject() { # id motiv
  local of ef; of=$(mktemp); ef=$(mktemp)
  : > "$of"; printf '%s\n' "$2" > "$ef"
  log "comandă $1 respinsă: $2"
  post_result "$1" 126 "$of" "$ef" 0 0
  rm -f "$of" "$ef"
}

handle_cmd() { # id op exp sig b64
  local id="$1" op="$2" exp="$3" sig="$4" b="$5" cmd="" now exp_s calc of ef t0 ec trunc
  [[ "$id" =~ ^[0-9a-f]{8,32}$ && "$exp" =~ ^[0-9]+$ && "$sig" =~ ^[0-9a-f]{64}$ ]] || { log "comandă malformată ignorată"; return; }
  [ -n "$b" ] && cmd=$(printf '%s' "$b" | base64 -d 2>/dev/null)
  now=$(date +%s); exp_s=$(( exp / 1000 ))
  calc=$(printf '%s|%s|%s|%s' "$id" "$op" "$exp" "$cmd" | openssl dgst -sha256 -hmac "$SIGN_KEY" -hex 2>/dev/null | sed 's/^.*= *//')
  if [ -z "$calc" ] || [ "$calc" != "$sig" ]; then log "comandă $id cu semnătură INVALIDĂ — ignorată"; return; fi
  if [ "$exp_s" -le "$now" ]; then log "comandă $id expirată — ignorată"; return; fi
  if [ $(( exp_s - now )) -gt 900 ]; then log "comandă $id cu expirare suspect de îndepărtată — ignorată"; return; fi
  mkdir -p "$STATE_DIR" 2>/dev/null
  if grep -qx "$id" "$STATE_DIR/seen" 2>/dev/null; then log "comandă $id deja executată — ignorată (replay)"; return; fi
  echo "$id" >> "$STATE_DIR/seen" 2>/dev/null; tail -n 200 "$STATE_DIR/seen" > "$STATE_DIR/seen.n" 2>/dev/null && mv "$STATE_DIR/seen.n" "$STATE_DIR/seen" 2>/dev/null

  of=$(mktemp); ef=$(mktemp)
  case "$op" in
    reboot|shutdown)
      log "comandă semnată: $op"
      printf 'se execută %s în câteva secunde\n' "$op" > "$of"; : > "$ef"
      post_result "$id" 0 "$of" "$ef" 0 0
      if [ "${PVMON_DRY_POWER:-0}" = 1 ]; then log "(test) $op nu se execută"; else
        if [ "$op" = reboot ]; then ( sleep 3; systemctl reboot 2>/dev/null || reboot ) >/dev/null 2>&1 &
        else ( sleep 3; systemctl poweroff 2>/dev/null || poweroff ) >/dev/null 2>&1 & fi
      fi ;;
    exec)
      if ! command_allowed "$cmd" && [ "$ALLOW_CUSTOM" != 1 ]; then
        reject "$id" "Comandă nepermisă: agentul acceptă doar acțiunile din catalog. Pentru comenzi personalizate setează ALLOW_CUSTOM=1 în $CONF și repornește serviciul pvmon-agent."
        rm -f "$of" "$ef"; return
      fi
      log "execut comanda $id: ${cmd:0:120}"
      t0=$(date +%s%3N)
      timeout 180 sh -c "$cmd" > "$of" 2> "$ef"; ec=$?
      trunc=0; [ "$(wc -c < "$of")" -gt 60000 ] && trunc=1
      post_result "$id" "$ec" "$of" "$ef" "$(( $(date +%s%3N) - t0 ))" "$trunc" ;;
    *) log "operație necunoscută: $op" ;;
  esac
  rm -f "$of" "$ef"
}

poll_loop() {
  local out wait=0 line tag id op exp sig b
  out=$(mktemp)
  while true; do
    api /api/agent/poll - "$out" 35
    if [ "$HTTP" = 200 ]; then
      wait=0
      while IFS=$'\t' read -r tag id op exp sig b; do
        [ "$tag" = CMD ] || continue
        handle_cmd "$id" "$op" "$exp" "$sig" "$b"
      done < "$out"
    else
      [ "$wait" -lt 60 ] && wait=$(( wait + 5 )); [ "$HTTP" = 401 ] && log "autentificare respinsă (mașina a fost ștearsă din dashboard?)"
      sleep "$wait"
    fi
  done
}

# ───────────────────────── program ─────────────────────────
case "${1:-}" in
  --version) echo "$VERSION"; exit 0 ;;
  --once) load_conf >/dev/null 2>&1 || true; collect; exit 0 ;;
  --check)
    load_conf || { echo "✘ configurare incompletă în $CONF"; exit 1; }
    [ "$INSECURE" = 1 ] && CURL_BASE+=(-k)
    code=$(curl "${CURL_BASE[@]}" --max-time 10 -o /dev/null -w '%{http_code}' "$SERVER/login" 2>/dev/null) || code=000
    if [ "$code" = 000 ]; then echo "✘ nu pot ajunge la $SERVER"; exit 1; fi
    f=$(mktemp); collect > "$f"; api /api/agent/report "$f" /dev/null 20; rm -f "$f"
    if [ "$HTTP" = 200 ]; then echo "✔ conectat la $SERVER, raport trimis"; exit 0; fi
    echo "✘ serverul a răspuns HTTP $HTTP la raport (token invalid?)"; exit 1 ;;
  '') ;;
  *) echo "Opțiune necunoscută: $1" >&2; exit 2 ;;
esac

load_conf || { log "configurare lipsă/incompletă în $CONF — rulează din nou instalarea"; exit 1; }
[ "$INSECURE" = 1 ] && { CURL_BASE+=(-k); log "ATENȚIE: INSECURE=1 — certificatul serverului nu e verificat"; }
mkdir -p "$STATE_DIR" 2>/dev/null
log "pornit v$VERSION → $SERVER (interval ${INTERVAL}s, comenzi personalizate: $([ "$ALLOW_CUSTOM" = 1 ] && echo da || echo nu))"

poll_loop &
POLL_PID=$!
trap 'kill "$POLL_PID" 2>/dev/null; exit 0' INT TERM
trap 'kill "$POLL_PID" 2>/dev/null' EXIT

report_file=$(mktemp); resp_file=$(mktemp); backoff=0
while true; do
  t0=$(date +%s)
  collect > "$report_file"
  api /api/agent/report "$report_file" "$resp_file" 20
  if [ "$HTTP" = 200 ]; then
    backoff=0
    srv_int=$(awk -F'\t' '$1 == "interval" { print $2 }' "$resp_file" | head -1)
    [[ "$srv_int" =~ ^[0-9]+$ ]] && [ "$srv_int" -ge 2 ] && [ "$srv_int" -le 300 ] && INTERVAL="$srv_int"
  else
    [ "$backoff" -lt 60 ] && backoff=$(( backoff + 5 ))
    log "raportul nu a fost acceptat (HTTP $HTTP); reîncerc"
  fi
  spent=$(( $(date +%s) - t0 )); nap=$(( INTERVAL - spent + backoff ))
  [ "$nap" -ge 1 ] || nap=1
  sleep "$nap"
done
