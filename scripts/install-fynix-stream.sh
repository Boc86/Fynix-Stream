#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Fynix Stream — Interactive Installer / Updater / Uninstaller (TUI)
#
#  Features:
#    • Auto-detects the Linux distribution and its package family
#    • Detects an existing install (deb / rpm) + its version
#    • Offers install, update (when a newer version exists), or uninstall
#    • Installs via the native package manager (apt/dnf/zypper/rpm)
#    • Fynix-themed UI (gold #e8b339 on dark) with arrow-key navigation
#
#  Requires: bash 4+, curl, python3, and the relevant package manager.
# ─────────────────────────────────────────────────────────────────────────────

set -uo pipefail

# ── Palette ──────────────────────────────────────────────────────────────────
GOLD=$'\033[38;2;232;179;57m'
BOLD=$'\033[1m'
DIM=$'\033[2m'
WHITE=$'\033[38;2;255;255;255m'
GREY=$'\033[38;2;160;160;160m'
GREEN=$'\033[38;2;80;220;120m'
RED=$'\033[38;2;240;100;100m'
YELLOW=$'\033[38;2;240;200;80m'
RESET=$'\033[0m'
CLEAR=$'\033[2J\033[H'

APP="Fynix Stream"
BIN="fynix-stream"
REPO="Boc86/Fynix-Stream"
BRANCH="main"
API="https://api.github.com/repos/$REPO/releases/latest"
STATE_DIR="$HOME/.local/share/fynix-stream"
STATE_FILE="$STATE_DIR/install-info.json"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/512x512/apps"
DESKTOP_FILE="$DESKTOP_DIR/fynix-stream.desktop"

# Pre-declare release variables so they're bound under `set -u` even if
# fetch_release() fails before setting them.
RELEASE_TAG=""
RELEASE_VER=""
PKG_TYPE=""
PKG_URL=""
ASSET_DEB=""
ASSET_RPM=""
PKG_MANAGER=""

# ── Detect terminal size ──────────────────────────────────────────────────────
term_width=80
term_height=24
if [[ -t 1 ]]; then
  term_width=$(tput cols 2>/dev/null || echo 80)
  term_height=$(tput lines 2>/dev/null || echo 24)
fi

# ── Logging helpers ─────────────────────────────────────────────────────────
log()  { printf "${WHITE}%s${RESET}\n" "$*"; }
info() { printf "  ${DIM}›${RESET} ${GREY}%s${RESET}\n" "$*"; }
ok()   { printf "  ${GREEN}✓${RESET} ${WHITE}%s${RESET}\n" "$*"; }
warn() { printf "  ${YELLOW}!${RESET} ${WHITE}%s${RESET}\n" "$*"; }
err()  { printf "  ${RED}✗${RESET} ${WHITE}%s${RESET}\n" "$*"; }

# ── Banner ──────────────────────────────────────────────────────────────────
banner() {
  printf "${CLEAR}"
  echo
  printf "  ${GOLD}${BOLD}▶  FYNIX STREAM${RESET}\n"
  echo
  printf "  ${GREY}Self-hosted media hub — MDBList · Vyla · Live TV · YouTube${RESET}\n"
  echo
  printf "  ${DIM}Interactive installer · updater · uninstaller${RESET}\n"
  echo
}

# ── Human-readable byte size ────────────────────────────────────────────────
hr_size() {
  local b=$1
  (( b >= 1073741824 )) && { printf "%.1f GB" "$(echo "$b"|awk '{printf "%.1f",$1/1073741824}')"; return; }
  (( b >= 1048576 ))    && { printf "%.1f MB" "$(echo "$b"|awk '{printf "%.1f",$1/1048576}')"; return; }
  (( b >= 1024 ))       && { printf "%.0f KB" "$(echo "$b"|awk '{printf "%.1f",$1/1024}')"; return; }
  printf "%d B" "$b"
}

# Seconds -> Hh Mm Ss (non-numeric / '--' -> "--")
fmt_dur() {
  local s=$1
  [[ "$s" =~ ^[0-9]+$ ]] || { printf '%s' "$s"; return; }
  (( s < 0 )) && s=0
  local h=$(( s/3600 )); local m=$(( (s%3600)/60 )); local ss=$(( s%60 ))
  if (( h > 0 )); then printf "%dh%02dm" $h $m
  elif (( m > 0 )); then printf "%dm%02ds" $m $ss
  else printf "%ds" $ss; fi
}

# ── Download with live speed / percentage / ETA ─────────────────────────────
download() {
  local url="$1"; local out="$2"
  local name; name=$(basename "$url")

  # Get total size — HEAD first, then a ranged GET fallback (GitHub answers
  # that with the full Content-Length).
  local total=0
  total=$(curl -sIL --max-time 20 "$url" 2>/dev/null | tr -d '\r' | awk -F': ' 'tolower($1)=="content-length"{s=$2} END{print s+0}')
  [[ "$total" =~ ^[0-9]+$ ]] || total=0
  if (( total == 0 )); then
    total=$(curl -sI -L --range 0-0 --max-time 20 "$url" 2>/dev/null | tr -d '\r' | awk -F': ' 'tolower($1)=="content-length"{s=$2} END{print s+0}')
    [[ "$total" =~ ^[0-9]+$ ]] || total=0
  fi

  curl -sL --max-time 900 "$url" -o "$out" &
  local pid=$!
  local start=$SECONDS
  local prev=0 prevt=$SECONDS
  local spin='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'; local si=0

  while kill -0 "$pid" 2>/dev/null; do
    local now=$SECONDS
    local cur=0; [[ -f "$out" ]] && cur=$(stat -c%s "$out" 2>/dev/null || echo 0)
    local pct=0; (( total > 0 )) && pct=$(( cur * 100 / total ))
    local dt=$(( now - prevt )); (( dt < 1 )) && dt=1
    local rate=$(( (cur - prev) / dt ))
    prev=$cur; prevt=$now
    local eta="--"; local rem=$(( total - cur ))
    if (( rate > 0 )) && (( total > 0 )); then
      eta=$(( rem / rate ))
    fi
    printf "\r  ${GOLD}%s${RESET} ${WHITE}%-34s${RESET} ${BOLD}%3d%%${RESET} ${GREY}%s/s  ETA %s${RESET}" \
      "${spin:si++%10:1}" "$name" "$pct" "$(hr_size $rate)" "$(fmt_dur $eta)"
    sleep 0.1
  done
  wait "$pid"
  local rc=$?
  if [[ $rc -eq 0 && -s "$out" ]]; then
    printf "\r  ${GREEN}✓${RESET} ${WHITE}%-34s${RESET} ${BOLD}100%%${RESET} ${GREY}complete${RESET}\n" "$name"
    return 0
  else
    printf "\r  ${RED}✗${RESET} ${WHITE}%-34s${RESET} ${RED}download failed${RESET}\n" "$name"
    return 1
  fi
}

# ── Spinner (generic, for non-download waits) ────────────────────────────────
spinner() {
  local pid=$1; local msg="$2"; local frames="⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
  local i=0
  while kill -0 "$pid" 2>/dev/null; do
    printf "\r  ${GOLD}%s${RESET} ${GREY}%s${RESET}" "${frames:i++%10:1}" "$msg"
    sleep 0.1
  done
  printf "\r  ${GREEN}✓${RESET} ${GREY}%s${RESET}\n" "$msg"
}

# ── Key read ─────────────────────────────────────────────────────────────────
read_key() {
  local key
  IFS= read -rsn1 key 2>/dev/null
  if [[ $key == $'\e' ]]; then
    IFS= read -rsn2 -t 0.01 tail 2>/dev/null
    key+=$tail
  fi
  printf '%s' "$key"
}

# ── Menu widget (arrow keys) ─────────────────────────────────────────────────
#  Usage: menu "Title" "opt1|opt2|opt3" -> sets MENU_SEL (1-based index)
menu() {
  local title="$1"; local IFS='|'; local -a opts=($2); local n=${#opts[@]}
  local sel=0; local key
  while true; do
    printf "${CLEAR}"
    banner
    info_bar
    if [[ -n $title ]]; then printf "  ${BOLD}${WHITE}%s${RESET}\n" "$title"; echo; fi
    for i in "${!opts[@]}"; do
      if (( i == sel )); then
        printf "  ${GOLD}▸ ${BOLD}${WHITE}%s${RESET}\n" "${opts[i]}"
      else
        printf "    ${GREY}%s${RESET}\n" "${opts[i]}"
      fi
    done
    echo
    printf "  ${DIM}↑/↓ navigate · Enter select · q quit${RESET}\n"
    key=$(read_key)
    case "$key" in
      $'\e[A'|$'[[A') (( sel = (sel - 1 + n) % n )) ;;
      $'\e[B'|$'[[B') (( sel = (sel + 1) % n )) ;;
      '') break ;;
      q|Q) MENU_SEL=0; return 1 ;;
    esac
  done
  MENU_SEL=$(( sel + 1 ))
}

# ── Yes/No widget ────────────────────────────────────────────────────────────
confirm() {
  local prompt="$1"; local sel=0; local key
  while true; do
    printf "${CLEAR}"
    banner
    info_bar
    printf "  ${BOLD}${WHITE}%s${RESET}\n" "$prompt"; echo
    if (( sel == 0 )); then
      printf "  ${GOLD}▸ ${BOLD}${WHITE}[ Yes ]${RESET}    ${GREY}[ No ]${RESET}\n"
    else
      printf "    ${GREY}[ Yes ]${RESET}    ${GOLD}▸ ${BOLD}${WHITE}[ No ]${RESET}\n"
    fi
    echo; printf "  ${DIM}←/→ navigate · Enter select${RESET}\n"
    key=$(read_key)
    case "$key" in
      $'\e[D'|$'[[D') sel=0 ;;
      $'\e[C'|$'[[C') sel=1 ;;
      '') break ;;
      q|Q) return 1 ;;
    esac
  done
  [[ $sel -eq 0 ]]
}

# ── Distro detection ─────────────────────────────────────────────────────────
detect_distro() {
  DISTRO_ID=""; DISTRO_NAME=""; DISTRO_FAMILY=""; PKG_MANAGER=""; SUPPORTS_DEB=false; SUPPORTS_RPM=false
  if [[ -r /etc/os-release ]]; then
    . /etc/os-release 2>/dev/null
    DISTRO_ID="${ID:-unknown}"
    DISTRO_NAME="${NAME:-Unknown}"
  fi
  case ",${ID_LIKE:-},$ID," in
    *,debian,*|*,ubuntu,*|*,linuxmint,*) DISTRO_FAMILY="debian"; PKG_MANAGER="apt"; SUPPORTS_DEB=true ;;
    *,fedora,*|*,rhel,*|*,centos,*|*,nobara,*|*,suse,*|*,opensuse,*) DISTRO_FAMILY="rhel"; PKG_MANAGER="dnf"; SUPPORTS_RPM=true ;;
    *,arch,*|*,archlinux,*) DISTRO_FAMILY="arch" ;;
  esac
  if $SUPPORTS_DEB && ! command -v apt &>/dev/null && command -v dpkg &>/dev/null; then PKG_MANAGER="dpkg"; fi
  if $SUPPORTS_RPM; then
    if command -v dnf &>/dev/null; then PKG_MANAGER="dnf"
    elif command -v zypper &>/dev/null; then PKG_MANAGER="zypper"; DISTRO_FAMILY="suse"
    elif command -v rpm &>/dev/null; then PKG_MANAGER="rpm"; fi
  fi
  # Arch (and friends): no native deb/rpm support — allow rpm via pacman's
  # AUR tooling absence → fall back to rpm direct install if rpm exists.
  if [[ "$DISTRO_FAMILY" == "arch" ]]; then
    if command -v rpm &>/dev/null; then SUPPORTS_RPM=true; PKG_MANAGER="rpm"
    elif command -v dpkg &>/dev/null; then SUPPORTS_DEB=true; PKG_MANAGER="dpkg"; fi
  fi
}

# ── Version comparison (semver-lite) ─────────────────────────────────────────
ver_gt() { # ver_gt A B -> true if A > B
  local A="${1//v/}"; local B="${2//v/}"
  [[ "$A" =~ ^[0-9] ]] || A="0"
  [[ "$B" =~ ^[0-9] ]] || B="0"
  [[ "$A" == "$B" ]] && return 1
  local IFS=.
  local a=($A); local b=($B)
  local i
  for ((i=0;i<${#a[@]}||i<${#b[@]};i++)); do
    local an=${a[i]:-0}; local bn=${b[i]:-0}
    an="${an//[^0-9]/}"; bn="${bn//[^0-9]/}"
    an="${an:-0}"; bn="${bn:-0}"
    (( an > bn )) && return 0
    (( an < bn )) && return 1
  done
  return 1
}

# ── Fetch latest release assets ──────────────────────────────────────────────
fetch_release() {
  info "Querying GitHub for the latest release…"
  local tmp json
  tmp=$(mktemp)
  curl -sL --max-time 30 "$API" -o "$tmp" &
  spinner $! "Contacting GitHub releases API"
  if ! command -v python3 &>/dev/null; then err "python3 is required to parse release metadata."; rm -f "$tmp"; return 1; fi
  json=$(python3 - "$tmp" <<'PY'
import sys, json
try:
    d = json.load(open(sys.argv[1]))
    tag = d.get('tag_name','')
    out = {'tag': tag, 'assets': []}
    for a in d.get('assets', []):
        n = a.get('name','')
        out['assets'].append({'name': n, 'url': a.get('browser_download_url','')})
    print(json.dumps(out))
except Exception as e:
    print('ERR:'+str(e))
PY
  )
  rm -f "$tmp"
  if [[ "$json" == ERR* ]]; then err "Failed to parse release data: ${json#ERR:}"; return 1; fi
  RELEASE_TAG=$(printf '%s' "$json" | python3 -c "import sys,json; print(json.load(sys.stdin)['tag'])")
  RELEASE_VER=${RELEASE_TAG#v}
  ASSET_DEB=$(printf '%s' "$json" | python3 -c "import sys,json; d=json.load(sys.stdin); print(next((a['url'] for a in d['assets'] if a['name'].endswith('.deb')),''))")
  ASSET_RPM=$(printf '%s' "$json" | python3 -c "import sys,json; d=json.load(sys.stdin); print(next((a['url'] for a in d['assets'] if a['name'].endswith('.rpm')),''))")
  if [[ -z "$RELEASE_TAG" ]]; then err "No releases found on $REPO yet."; return 1; fi
  return 0
}

# ── Existing install detection ───────────────────────────────────────────────
detect_install() {
  INSTALLED=false; INSTALLED_TYPE=""; INSTALLED_VERSION=""; INSTALLED_PATH=""
  # 1) State file (most reliable)
  if [[ -r "$STATE_FILE" ]]; then
    local data
    data=$(python3 -c "import json,sys; d=json.load(open('$STATE_FILE')); print(d.get('type','')+'|'+d.get('version','')+'|'+d.get('path',''))" 2>/dev/null)
    if [[ -n "$data" ]]; then
      IFS='|' read -r INSTALLED_TYPE INSTALLED_VERSION INSTALLED_PATH <<< "$data"
      if [[ -n "$INSTALLED_PATH" && -e "$INSTALLED_PATH" ]]; then INSTALLED=true; fi
    fi
  fi
  # 2) Native package
  if ! $INSTALLED && command -v "$BIN" &>/dev/null; then
    INSTALLED_PATH=$(command -v "$BIN")
    if command -v dpkg &>/dev/null && dpkg -l "$BIN" &>/dev/null 2>&1 | grep -q '^ii'; then
      INSTALLED=true; INSTALLED_TYPE="deb"; INSTALLED_VERSION=$(dpkg-query -W -f='${Version}' "$BIN" 2>/dev/null | sed 's/.*://; s/~.*//')
    elif command -v rpm &>/dev/null && rpm -q "$BIN" &>/dev/null 2>&1; then
      INSTALLED=true; INSTALLED_TYPE="rpm"; INSTALLED_VERSION=$(rpm -q --qf '%{V}' "$BIN" 2>/dev/null)
    fi
  fi
}

# ── Static info box (always shown above the choices) ─────────────────────────
info_bar() {
  echo
  printf "  ${BOLD}${WHITE}Installation Summary${RESET}\n"
  printf "  ${GREY}$(printf '%*s' $((term_width-2)) '' | tr ' ' '─')${RESET}\n"
  printf "  ${DIM}Linux Distribution${RESET}  ${WHITE}$DISTRO_NAME${RESET}\n"
  printf "  ${DIM}Package family${RESET}      ${WHITE}$DISTRO_FAMILY${RESET} ($PKG_MANAGER)\n"
  echo
  if $INSTALLED; then
    local vlabel="${INSTALLED_VERSION:-unknown}"
    printf "  ${DIM}Current install${RESET}     ${WHITE}Found${RESET}\n"
    printf "  ${DIM}Install type${RESET}      ${WHITE}$INSTALLED_TYPE${RESET}\n"
    printf "  ${DIM}Version${RESET}           ${WHITE}v$vlabel${RESET}\n"
    printf "  ${DIM}Location${RESET}          ${WHITE}$INSTALLED_PATH${RESET}\n"
  else
    printf "  ${DIM}Current install${RESET}     ${GREY}No installation detected${RESET}\n"
  fi
  echo
  printf "  ${DIM}Latest release${RESET}    ${BOLD}${GOLD}v$RELEASE_VER${RESET}\n"
  printf "  ${GREY}$(printf '%*s' $((term_width-2)) '' | tr ' ' '─')${RESET}\n"
}

info_screen() {
  printf "${CLEAR}"
  banner
  info_bar
}

write_state() {
  mkdir -p "$STATE_DIR"
  python3 - "$STATE_FILE" "$1" "$2" "$3" <<'PY'
import json, sys
f, t, v, p = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
json.dump({'type': t, 'version': v, 'path': p}, open(f, 'w'))
PY
}

# ── Icon + desktop entry ─────────────────────────────────────────────────────
install_icon() {
  mkdir -p "$ICON_DIR"
  local icon="$ICON_DIR/fynix-stream.png"
  curl -sL --max-time 20 "https://raw.githubusercontent.com/$REPO/$BRANCH/build/icon.png" -o "$icon" 2>/dev/null
  if [[ ! -s "$icon" ]]; then icon="video-player"; fi
  printf '%s' "$icon"
}

install_desktop() {
  local execpath="$1"; local icon="$2"
  mkdir -p "$DESKTOP_DIR"
  cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Name=$APP
Exec=$execpath
Terminal=false
Type=Application
Icon=$icon
Categories=AudioVideo;Video;Player;
StartupWMClass=fynix-stream
Comment=Self-hosted media hub — MDBList, Vyla, Live TV and YouTube
X-Fynix-Version=$RELEASE_VER
EOF
  cleanup_stale_desktop
  if command -v update-desktop-database &>/dev/null; then update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true; fi
}

# Removes stale .desktop files for Fynix STREAM only — never touches entries
# belonging to other Fynix apps (e.g. Fynix Hub).
cleanup_stale_desktop() {
  local -a dirs=("$DESKTOP_DIR" "/usr/share/applications" "/usr/local/share/applications")
  local d f canname fname
  canname=$(basename "$DESKTOP_FILE")
  for d in "${dirs[@]}"; do
    [[ -d "$d" ]] || continue
    shopt -s nocaseglob nullglob
    local stale=()
    for f in "$d"/*fynix-stream*.desktop; do
      fname=$(basename "$f")
      if [[ "${fname,,}" != "${canname,,}" ]]; then
        stale+=("$f")
      fi
    done
    shopt -u nocaseglob nullglob
    for f in "${stale[@]}"; do
      if grep -qai 'fynix-stream' "$f" 2>/dev/null; then
        warn "Removing stale desktop entry: $f"; rm -f "$f" 2>/dev/null
      fi
    done
  done
}

# ── Package-type selection ───────────────────────────────────────────────────
choose_pkgtype() {
  local opts=""; local urls=""
  if $SUPPORTS_DEB && [[ -n "$ASSET_DEB" ]]; then opts+="Debian package (.deb)|"; urls+="$ASSET_DEB|"; fi
  if $SUPPORTS_RPM && [[ -n "$ASSET_RPM" ]]; then opts+="Red Hat package (.rpm)|"; urls+="$ASSET_RPM|"; fi
  opts="${opts%|}"; urls="${urls%|}"
  if [[ -z "$opts" ]]; then err "No compatible package for $DISTRO_NAME."; return 1; fi
  menu "Select package type for $DISTRO_NAME" "$opts"
  local idx=$MENU_SEL
  IFS='|' read -ra U <<< "$urls"
  local map=()
  $SUPPORTS_DEB && [[ -n "$ASSET_DEB" ]] && map+=("deb")
  $SUPPORTS_RPM && [[ -n "$ASSET_RPM" ]] && map+=("rpm")
  PKG_TYPE="${map[idx-1]}"
  PKG_URL="${U[idx-1]}"
}

# ── Install routine ──────────────────────────────────────────────────────────
do_install() {
  [[ -z "${PKG_TYPE:-}" ]] && choose_pkgtype
  [[ -z "${PKG_TYPE:-}" ]] && { err "No package selected."; return 1; }
  local tmpd; tmpd=$(mktemp -d)
  local icon; icon=$(install_icon)
  case "$PKG_TYPE" in
    deb)
      local pkg="$tmpd/fynix-stream.deb"
      download "$PKG_URL" "$pkg" || { err "Download failed."; rm -rf "$tmpd"; return 1; }
      info "Installing with $PKG_MANAGER…"
      case "$PKG_MANAGER" in
        apt)  sudo apt-get install -y "$pkg" 2>&1 | tail -3 || { sudo dpkg -i "$pkg" && sudo apt-get install -f -y; } ;;
        *)    sudo dpkg -i "$pkg" ;;
      esac
      INSTALLED_PATH=$(command -v "$BIN" || echo "/usr/bin/$BIN")
      write_state "deb" "$RELEASE_VER" "$INSTALLED_PATH"
      install_desktop "$INSTALLED_PATH" "$icon"
      ;;
    rpm)
      local pkg="$tmpd/fynix-stream.rpm"
      download "$PKG_URL" "$pkg" || { err "Download failed."; rm -rf "$tmpd"; return 1; }
      info "Installing with $PKG_MANAGER…"
      case "$PKG_MANAGER" in
        dnf)    sudo dnf install -y "$pkg" ;;
        zypper) sudo zypper install -y "$pkg" ;;
        *)      sudo rpm -i "$pkg" ;;
      esac
      INSTALLED_PATH=$(command -v "$BIN" || echo "/usr/bin/$BIN")
      write_state "rpm" "$RELEASE_VER" "$INSTALLED_PATH"
      install_desktop "$INSTALLED_PATH" "$icon"
      ;;
  esac
  rm -rf "$tmpd"
  ok "$APP v$RELEASE_VER installed ($PKG_TYPE)"
  info "Launch it from your application menu or run: $INSTALLED_PATH"
}

# ── Update routine ───────────────────────────────────────────────────────────
do_update() {
  local new_type="${1:-}"; local new_url="${2:-}"

  # Type change: remove the old install first, then fresh-install the new type.
  if [[ -n "$new_type" && "$new_type" != "$INSTALLED_TYPE" ]]; then
    warn "Switching package type: $INSTALLED_TYPE -> $new_type"
    warn "Removing old $INSTALLED_TYPE install first…"
    PKG_TYPE="$new_type"; PKG_URL="$new_url"
    do_uninstall 2>/dev/null
    do_install
    return $?
  fi

  info "Updating $INSTALLED_TYPE install from v$INSTALLED_VERSION to v$RELEASE_VER…"
  local tmpd; tmpd=$(mktemp -d)
  local url=""
  if [[ "$INSTALLED_TYPE" == "deb" ]]; then url="$ASSET_DEB"; else url="$ASSET_RPM"; fi
  [[ -z "$url" ]] && { err "No matching asset for $INSTALLED_TYPE in the latest release."; rm -rf "$tmpd"; return 1; }
  local pkg="$tmpd/fynix-stream.$INSTALLED_TYPE"
  download "$url" "$pkg" || { err "Download failed."; rm -rf "$tmpd"; return 1; }
  info "Installing with $PKG_MANAGER…"
  if [[ "$INSTALLED_TYPE" == "deb" ]]; then
    case "$PKG_MANAGER" in apt) sudo apt-get install -y "$pkg";; *) sudo dpkg -i "$pkg";; esac
  else
    case "$PKG_MANAGER" in dnf) sudo dnf install -y "$pkg";; zypper) sudo zypper install -y "$pkg";; *) sudo rpm -U "$pkg";; esac
  fi
  write_state "$INSTALLED_TYPE" "$RELEASE_VER" "$INSTALLED_PATH"
  rm -rf "$tmpd"
  ok "Updated to v$RELEASE_VER"
}

do_uninstall() {
  info "Removing $APP ($INSTALLED_TYPE)…"
  case "$INSTALLED_TYPE" in
    deb)  sudo apt-get remove -y "$BIN" 2>/dev/null || sudo dpkg -r "$BIN" 2>/dev/null || true ;;
    rpm)  sudo dnf remove -y "$BIN" 2>/dev/null || sudo rpm -e "$BIN" 2>/dev/null || true ;;
  esac
  rm -f "$DESKTOP_FILE"
  cleanup_stale_desktop
  rm -f "$ICON_DIR/fynix-stream.png"
  rm -f "$STATE_FILE"
  ok "Uninstalled $APP"
}

# Default install = first valid package for this distro
choose_default() {
  if $SUPPORTS_DEB && [[ -n "$ASSET_DEB" ]]; then PKG_TYPE="deb"; PKG_URL="$ASSET_DEB"; do_install; return; fi
  if $SUPPORTS_RPM && [[ -n "$ASSET_RPM" ]]; then PKG_TYPE="rpm"; PKG_URL="$ASSET_RPM"; do_install; return; fi
  err "No compatible package found for $DISTRO_NAME."
  return 1
}

# ── Main flow ────────────────────────────────────────────────────────────────
main() {
  # Handle --update flag: non-interactive update of an existing install.
  if [[ "${1:-}" == "--update" ]]; then
    detect_distro
    detect_install
    if ! fetch_release; then
      err "Could not reach GitHub (or no releases yet). Check your connection."
      exit 1
    fi
    # Refresh this script from the repo so future --update runs use the latest.
    if [[ -n "${INSTALLED_PATH:-}" && -e "${INSTALLED_PATH:-}" ]]; then
      local install_dir script_dest
      install_dir="$(dirname "$INSTALLED_PATH")"
      script_dest="$install_dir/install-fynix-stream.sh"
      if curl -sL --max-time 30 "https://raw.githubusercontent.com/$REPO/$BRANCH/scripts/install-fynix-stream.sh" \
        -o "$script_dest" 2>/dev/null; then
        chmod +x "$script_dest" 2>/dev/null || true
        ok "Updated installer script → $script_dest"
      fi
    fi
    if $INSTALLED && [[ "$INSTALLED_VERSION" == "$RELEASE_VER" ]]; then
      warn "You are already on the latest version (v$RELEASE_VER). No update needed."
      exit 0
    fi
    if ! $INSTALLED; then
      choose_default
      exit $?
    fi
    do_update "$INSTALLED_TYPE" ""
    exit $?
  fi

  # Non-interactive override: called with args → quick install.
  if [[ $# -gt 0 ]]; then
    detect_distro
    fetch_release || exit 1
    do_install
    exit $?
  fi

  detect_distro
  detect_install
  if ! fetch_release; then
    info_screen
    err "Could not reach GitHub. Check your connection."
    exit 1
  fi
  info_screen
  if $INSTALLED; then
    if ver_gt "$RELEASE_VER" "$INSTALLED_VERSION"; then
      warn "A newer version is available: ${BOLD}${GOLD}v$RELEASE_VER${RESET}"
      menu "What would you like to do?" "Update to v$RELEASE_VER|Change package type|Reinstall v$RELEASE_VER|Uninstall|Exit"
      case $MENU_SEL in
        1) do_update "$INSTALLED_TYPE" "" ;;
        2) choose_pkgtype && do_update "$PKG_TYPE" "$PKG_URL" ;;
        3) do_install ;;
        4) if confirm "Uninstall $APP v$INSTALLED_VERSION?"; then do_uninstall; fi ;;
        5|0) log "Bye."; exit 0 ;;
      esac
    else
      ok "You already have the latest version (v$RELEASE_VER)."
      menu "What would you like to do?" "Change package type|Reinstall v$RELEASE_VER|Uninstall|Exit"
      case $MENU_SEL in
        1) choose_pkgtype && do_update "$PKG_TYPE" "$PKG_URL" ;;
        2) do_install ;;
        3) if confirm "Uninstall $APP v$INSTALLED_VERSION?"; then do_uninstall; fi ;;
        4|0) log "Bye."; exit 0 ;;
      esac
    fi
  else
    log "No existing install detected."
    menu "Install $APP v$RELEASE_VER?" "Install now|Choose package type|Exit"
    case $MENU_SEL in
      1) choose_default ;;
      2) choose_pkgtype && do_install ;;
      3|0) log "Bye."; exit 0 ;;
    esac
  fi
  echo
  log "Done."
}

# Only run when executed directly (not when sourced for testing).
# When piped via `curl | bash`, BASH_SOURCE[0] may be empty/unset — use a
# safe default and also check $0 to distinguish direct execution from sourcing.
if [[ "${BASH_SOURCE[0]:-}" == "$0" ]] || [[ -z "${BASH_SOURCE[0]:-}" ]]; then
  main "$@"
fi