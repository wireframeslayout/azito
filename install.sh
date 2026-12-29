#!/bin/bash
set -eEuo pipefail

INSTALL_STAGE="initialization"
installer_error() {
  local status="$1" line="$2"
  printf 'ERROR: %s failed at line %s.\n' "$INSTALL_STAGE" "$line" >&2
  exit "$status"
}
trap 'installer_error "$?" "$LINENO"' ERR

# AZITO Hub Installer
# Usage: ./install.sh [--version <tag>] [--prefix <dir>] [--no-service] [--yes]

VERSION=""
PREFIX="$HOME/.azito"
NO_SERVICE=false
YES=false
REPO="wireframeslayout/azito"
TMPDIR_INSTALL=""
ENV_TMP=""

cleanup_install() {
  if [ -n "$ENV_TMP" ]; then rm -f "$ENV_TMP"; fi
  if [ -n "$TMPDIR_INSTALL" ]; then rm -rf "$TMPDIR_INSTALL"; fi
}
trap cleanup_install EXIT

fail() {
  local message="$1" status="${2:-1}" line="${3:-${BASH_LINENO[0]:-$LINENO}}"
  printf 'ERROR: %s\n' "$message" >&2
  printf 'ERROR: %s failed at line %s.\n' "$INSTALL_STAGE" "$line" >&2
  exit "$status"
}

usage() {
  cat <<EOF
AZITO Hub Installer

Usage: $0 [OPTIONS]

Options:
  --version <tag>    Version to install (default: latest release)
  --prefix <dir>     Installation prefix (default: ~/.azito)
  --no-service       Skip systemd/launchd service setup
  --yes              Skip confirmation prompts
  -h, --help         Show this help
EOF
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)  VERSION="$2"; shift 2 ;;
    --prefix)   PREFIX="$2"; shift 2 ;;
    --no-service) NO_SERVICE=true; shift ;;
    --yes)      YES=true; shift ;;
    -h|--help)  usage ;;
    *)          echo "Unknown option: $1" >&2; fail "invalid installer option" ;;
  esac
done

# ── Prompting ──
# Read from /dev/tty rather than stdin: under `curl … | bash` stdin is the
# script itself, so a plain `read` gets EOF and every prompt is silently
# skipped. Without a usable tty (CI, `--yes`) we never block — the caller gets
# the safe default instead.
INTERACTIVE=false
if [ "$YES" != true ] && [ -r /dev/tty ] && [ -t 1 ]; then
  INTERACTIVE=true
fi

# confirm <question> <default: y|n> → 0 when the answer is yes
confirm() {
  local question="$1" default="${2:-y}" ans hint
  if [ "$INTERACTIVE" != true ]; then
    [ "$default" = "y" ]
    return
  fi
  [ "$default" = "y" ] && hint="[Y/n]" || hint="[y/N]"
  printf '%s %s ' "$question" "$hint" > /dev/tty
  read -r ans < /dev/tty || ans=""
  [ -z "$ans" ] && ans="$default"
  case "$ans" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

# install_template <src> <dest> — copy a deploy/ template, substituting
# __AZITO_PREFIX__. The templates ship inside the release bundle so that
# deploy/ stays the only definition of the unit/plist (the installer and the
# manual-install docs both read the same file).
install_template() {
  local src="$1" dest="$2"
  if [ ! -f "$src" ]; then
    echo "ERROR: service template not found: $src" >&2
    echo "The release bundle looks incomplete. Re-download and try again." >&2
    fail "service template missing"
  fi
  sed "s|__AZITO_PREFIX__|${PREFIX}|g" "$src" > "$dest"
  echo "Installed $(basename "$dest") from bundled template."
}

# find_tailscale — prints the tailscale CLI to use, or fails when there is none. A Mac reached over SSH has a minimal
# PATH that lacks Homebrew's bin directories, so the known locations are tried in turn (PATH is not rewritten).
find_tailscale() {
  local candidate
  for candidate in tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
    if command -v "$candidate" >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

# tailscale_status <output file> — run the CLI directly so its PID can be
# stopped after five seconds on both Linux and macOS (which has no timeout).
tailscale_status() {
  local output_file="$1" tailscale_pid watchdog_pid status
  "$TAILSCALE_BIN" status --self --json > "$output_file" 2>/dev/null &
  tailscale_pid=$!
  (
    local timer_pid
    sleep 5 &
    timer_pid=$!
    trap 'kill "$timer_pid" 2>/dev/null || true; wait "$timer_pid" 2>/dev/null || true' EXIT
    wait "$timer_pid"
    kill "$tailscale_pid" 2>/dev/null || true
  ) &
  watchdog_pid=$!
  if wait "$tailscale_pid"; then
    status=0
  else
    status=$?
  fi
  kill "$watchdog_pid" 2>/dev/null || true
  wait "$watchdog_pid" 2>/dev/null || true
  return "$status"
}

# Refuse root
if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: Do not run this installer as root." >&2
  echo "Install as a regular user; the service runs under your account." >&2
  fail "installer cannot run as root"
fi

# A complete install remains a no-op. A partial current directory follows the
# regular install flow below, preserving any existing .env.
CURRENT="${PREFIX}/hub/current"
ENV_FILE="${PREFIX}/hub/.env"
BIN_DIR="$HOME/.local/bin"
if { [ -L "$CURRENT" ] || [ -d "$CURRENT" ]; } \
  && [ -x "${CURRENT}/node" ] \
  && [ -f "${CURRENT}/azito-hub.cjs" ] \
  && [ -f "${CURRENT}/version.txt" ] \
  && [ -f "${CURRENT}/run.sh" ] \
  && [ -f "${CURRENT}/deploy/azito-release.service" ] \
  && [ -f "${CURRENT}/deploy/com.azito.hub.plist" ] \
  && [ -f "$ENV_FILE" ] \
  && [ -x "${BIN_DIR}/azito" ]; then
  echo "AZITO is already installed at ${PREFIX}/hub/current"
  echo "  Version: $(head -1 "${PREFIX}/hub/current/version.txt" 2>/dev/null || echo unknown)"
  echo ""
  echo "This installer only handles first-time setup. To update:"
  echo "  From the UI:  Settings → System → Check for updates"
  echo "  By hand:      extract the tarball into ${PREFIX}/hub/<version> and"
  echo "                repoint ${PREFIX}/hub/current at it, then restart the service."
  echo "                See docs/install-and-update.md ('Manual install')."
  echo ""
  echo "Note: the in-app updater tracks stable releases only, so pre-releases"
  echo "      (v*-rc*) have to be switched by hand."
  exit 0
fi

# Detect platform
INSTALL_STAGE="platform detection"
OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Linux)  PLATFORM="linux" ;;
  Darwin) PLATFORM="darwin" ;;
  *)      echo "ERROR: Unsupported OS: $OS" >&2; fail "unsupported operating system" ;;
esac

case "$ARCH" in
  x86_64|amd64)  ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)             echo "ERROR: Unsupported architecture: $ARCH" >&2; fail "unsupported architecture" ;;
esac

# Resolve version
if [ -z "$VERSION" ]; then
  INSTALL_STAGE="version lookup"
  echo "Fetching latest release..."
  RELEASE_JSON=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest")
  VERSION=$(printf '%s\n' "$RELEASE_JSON" | grep -F '"tag_name"' | sed -n '1{s/.*"tag_name": *"\([^"]*\)".*/\1/p;}' || true)
  if [ -z "$VERSION" ]; then
    echo "ERROR: Could not determine latest version" >&2
    fail "version lookup returned no tag"
  fi
fi

TARBALL="azito-hub-${VERSION}-${PLATFORM}-${ARCH}.tar.gz"
DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${VERSION}"

echo ""
echo "  AZITO Hub Installer"
echo "  ─────────────────────"
echo "  Version:      ${VERSION}"
echo "  Platform:     ${PLATFORM}-${ARCH}"
echo "  Prefix:       ${PREFIX}"
echo "  Service:      $([ "$NO_SERVICE" = true ] && echo "skip" || echo "auto")"
echo ""

# ── Preflight: host dependencies ──
# Node and misao (the pane server) are bundled. AZITO runs git worktrees on the
# host, so git must exist. tmux and Tailscale are optional: tmux only matters if
# you want tmux windows next to misao ones; Tailscale gives remote access + push.
PKG_INSTALL=""
if command -v apt-get >/dev/null 2>&1; then
  PKG_INSTALL="sudo apt-get update && sudo apt-get install -y"
elif command -v dnf >/dev/null 2>&1; then
  PKG_INSTALL="sudo dnf install -y"
elif command -v pacman >/dev/null 2>&1; then
  PKG_INSTALL="sudo pacman -S --noconfirm"
elif command -v brew >/dev/null 2>&1; then
  PKG_INSTALL="brew install"
fi

MISSING_REQUIRED=""
command -v git >/dev/null 2>&1 || MISSING_REQUIRED="git"

if [ -n "$MISSING_REQUIRED" ]; then
  echo ""
  echo "Missing required dependencies: ${MISSING_REQUIRED// /, }"
  echo "  AZITO drives git worktrees on this host, so these are required."
  # Only ever install packages when a human is there to approve the sudo. A
  # piped or --yes run stops with instructions instead of escalating silently.
  if [ "$INTERACTIVE" = true ] && [ -n "$PKG_INSTALL" ] && confirm "Install them now (uses sudo)?" y; then
    # shellcheck disable=SC2086
    eval "$PKG_INSTALL $MISSING_REQUIRED"
    for dep in $MISSING_REQUIRED; do
      command -v "$dep" >/dev/null 2>&1 || { echo "ERROR: ${dep} is still missing after install." >&2; fail "required dependency remains missing"; }
    done
    echo "Dependencies installed."
  else
    echo ""
    echo "Install them and re-run this installer. For example:"
    echo "  ${PKG_INSTALL:-<your package manager>} ${MISSING_REQUIRED}"
    fail "required dependency missing"
  fi
fi

if ! command -v tmux >/dev/null 2>&1; then
  echo ""
  echo "Note: tmux not found (optional)."
  echo "  AZITO's panes run on the bundled misao daemon, so tmux is not needed."
  echo "  Install tmux later if you want to use tmux windows."
fi

INSTALL_STAGE="host preflight"
TAILSCALE_BIN="$(find_tailscale || true)"
if [ -z "$TAILSCALE_BIN" ]; then
  echo ""
  echo "Tailscale is not installed (optional)."
  echo "  It is what lets you reach AZITO from other devices and enables push"
  echo "  notifications over HTTPS. Without it AZITO only serves 127.0.0.1."
  if [ "$PLATFORM" = "linux" ] && confirm "Install Tailscale now (runs the official installer with sudo)?" n; then
    curl -fsSL https://tailscale.com/install.sh | sh
    TAILSCALE_BIN="$(find_tailscale || true)"
    if [ -n "$TAILSCALE_BIN" ]; then
      echo "Tailscale installed. Run 'sudo tailscale up --ssh' afterwards to join your tailnet."
    else
      echo "WARNING: Tailscale install did not complete; continuing without it." >&2
    fi
  else
    echo "  Skipping. See https://tailscale.com/download to add it later."
  fi
fi

# The bundle ships a Node binary for the hub process itself, but not npm/npx.
# Features that shell out still need Node on the host, so say so up front
# instead of letting the user hit it later in the Setup screen.
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Note: Node.js not found on this host."
  echo "  AZITO itself runs on the bundled Node, so the hub will start fine."
  echo "  Host Node.js (v24+) is still needed for:"
  echo "    - installing the browser runtime (uses npx)"
  echo "    - supervised worker windows (azs runs the supervisor with node)"
  echo "  Install it later with your package manager or nvm if you need those."
fi

for opt in claude codex; do
  command -v "$opt" >/dev/null 2>&1 || echo "Note: '${opt}' CLI not found — required only if you run ${opt} workers."
done

if ! confirm "Proceed with installation?" y; then
  echo "Aborted."
  exit 0
fi

# Download
INSTALL_STAGE="download"
TMPDIR_INSTALL=$(mktemp -d)

echo "Downloading ${TARBALL}..."
curl -fsSL -o "${TMPDIR_INSTALL}/${TARBALL}" "${DOWNLOAD_URL}/${TARBALL}"
curl -fsSL -o "${TMPDIR_INSTALL}/SHA256SUMS" "${DOWNLOAD_URL}/SHA256SUMS"

# Verify
INSTALL_STAGE="checksum verification"
echo "Verifying SHA256..."
EXPECTED=$(grep -F "${TARBALL}" "${TMPDIR_INSTALL}/SHA256SUMS" | awk -v name="$TARBALL" '$2 == name { print $1; exit }' || true)
if [ -z "$EXPECTED" ]; then
  fail "${TARBALL} not found in SHA256SUMS"
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL=$(sha256sum "${TMPDIR_INSTALL}/${TARBALL}" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL=$(shasum -a 256 "${TMPDIR_INSTALL}/${TARBALL}" | awk '{print $1}')
else
  echo "ERROR: No sha256sum or shasum found" >&2
  fail "SHA-256 utility missing"
fi

if [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "ERROR: SHA256 mismatch" >&2
  echo "  Expected: ${EXPECTED}" >&2
  echo "  Got:      ${ACTUAL}" >&2
  fail "SHA-256 mismatch"
fi
echo "SHA256 verified."

# Extract
INSTALL_STAGE="extract"
INSTALL_DIR="${PREFIX}/hub/${VERSION}"
SKIP_EXTRACT=false
CURRENT_ALREADY_TARGET=false
if [ -d "$CURRENT" ] && [ -d "$INSTALL_DIR" ] \
  && [ -x "${INSTALL_DIR}/node" ] \
  && [ -f "${INSTALL_DIR}/azito-hub.cjs" ] \
  && [ -f "${INSTALL_DIR}/version.txt" ] \
  && [ -f "${INSTALL_DIR}/run.sh" ] \
  && [ -f "${INSTALL_DIR}/deploy/azito-release.service" ] \
  && [ -f "${INSTALL_DIR}/deploy/com.azito.hub.plist" ]; then
  CURRENT_REAL=$(cd "$CURRENT" 2>/dev/null && pwd -P || true)
  INSTALL_REAL=$(cd "$INSTALL_DIR" 2>/dev/null && pwd -P || true)
  if [ -n "$CURRENT_REAL" ] && [ "$CURRENT_REAL" = "$INSTALL_REAL" ]; then
    SKIP_EXTRACT=true
    CURRENT_ALREADY_TARGET=true
    echo "The current version bundle is complete; skipping extraction."
  fi
fi
if [ "$SKIP_EXTRACT" != true ]; then
  mkdir -p "$INSTALL_DIR"
  echo "Extracting to ${INSTALL_DIR}..."
  tar xzf "${TMPDIR_INSTALL}/${TARBALL}" -C "$INSTALL_DIR"
fi

# macOS quarantine removal
if [ "$PLATFORM" = "darwin" ] && [ "$SKIP_EXTRACT" != true ]; then
  xattr -dr com.apple.quarantine "$INSTALL_DIR" 2>/dev/null || true
fi

# Symlink current
if [ "$CURRENT_ALREADY_TARGET" != true ]; then
  ln -sfn "$INSTALL_DIR" "${PREFIX}/hub/current"
  echo "Symlinked ${PREFIX}/hub/current → ${INSTALL_DIR}"
fi

# Create data directory
INSTALL_STAGE="data directory setup"
DATA_DIR="${PREFIX}/data"
if [ ! -d "$DATA_DIR" ]; then
  mkdir -p "$DATA_DIR"
  chmod 700 "$DATA_DIR"
fi

# Generate .env in a stable location (not inside versioned directory)
INSTALL_STAGE="configuration creation"
ENV_FILE="${PREFIX}/hub/.env"
if [ ! -f "$ENV_FILE" ]; then
  UI_TOKEN=$(openssl rand -hex 32)

  # AZITO binds to 127.0.0.1 and CORS/WebSocket only accept listed origins.
  # Detect Tailscale so remote access works out of the box: with `tailscale
  # serve` the browser's Origin is the MagicDNS HTTPS name, and without it the
  # user reaches http://<magicdns>:PORT directly. Both are added when present —
  # listing an origin the user does not use is harmless.
  ALLOWED_ORIGINS="http://localhost:3001"
  TS_DNS=""
  BIND_LINE="#AZITO_BIND=127.0.0.1"
  PUBLIC_URL_LINE="# AZITO_PUBLIC_URL=https://your-host.ts.net"
  if [ -n "$TAILSCALE_BIN" ]; then
    TS_STATUS_FILE="${TMPDIR_INSTALL}/tailscale-status.json"
    if tailscale_status "$TS_STATUS_FILE"; then
      TS_DNS=$(grep -o '"DNSName"[[:space:]]*:[[:space:]]*"[^"]*"' "$TS_STATUS_FILE" \
        | sed -n '1{s/.*"\([^"]*\)"$/\1/;s/\.$//;p;}' || true)
    else
      TS_DNS=""
    fi
    if [ -z "$TS_DNS" ]; then
      echo "WARNING: Tailscale DNS name unavailable; continuing without Tailscale settings." >&2
    fi
  fi

  # AZITO always listens on 127.0.0.1: local tmux panes reach the hub through
  # http://127.0.0.1:<port>, so binding to a Tailscale IP breaks them. Remote
  # access goes through 'tailscale serve', which forwards to localhost.
  if [ -n "$TS_DNS" ]; then
    PUBLIC_URL_LINE="AZITO_PUBLIC_URL=https://${TS_DNS}"
    echo ""
    echo "Tailscale detected (${TS_DNS})."
    echo "  Set AZITO_PUBLIC_URL=https://${TS_DNS}"
    echo "  For remote access, run: tailscale serve --bg 3001"
  elif [ -n "$TAILSCALE_BIN" ]; then
    echo ""
    echo "Tailscale detected, but no MagicDNS name was found."
    echo "  To use AZITO remotely, enable MagicDNS and HTTPS certificates in Tailscale,"
    echo "  run 'tailscale serve --bg 3001', and set AZITO_PUBLIC_URL=https://<your-magicdns-name>"
    echo "  in ${ENV_FILE}. Local use works as-is."
  fi
  if [ -n "$TS_DNS" ]; then
    ALLOWED_ORIGINS="${ALLOWED_ORIGINS},https://${TS_DNS},http://${TS_DNS}:3001"
  fi

  ENV_TMP=$(mktemp "${PREFIX}/hub/.env.tmp.XXXXXX")
  cat > "$ENV_TMP" <<ENVEOF
AZITO_DATA_DIR=${DATA_DIR}
AZITO_UI_TOKEN=${UI_TOKEN}
PORT=3001
# Origins allowed for CORS and WebSocket. Add entries here when you reach AZITO
# from a new hostname, then restart the service.
AZITO_ALLOWED_ORIGINS=${ALLOWED_ORIGINS}
# Listen address. Default is 127.0.0.1 — keep it and use a reverse proxy
# (e.g. tailscale serve) for remote access. 0.0.0.0 is rejected.
${BIND_LINE}
# URL that supervisors and remote agents use to reach this hub.
# Must be reachable from tmux panes. When using tailscale serve,
# set this to your MagicDNS HTTPS URL (e.g. https://myhost.ts.net).
${PUBLIC_URL_LINE}
ENVEOF
  chmod 600 "$ENV_TMP"
  mv "$ENV_TMP" "$ENV_FILE"
  ENV_TMP=""
  if [ -n "$TS_DNS" ]; then
    echo "Detected Tailscale host ${TS_DNS} — added to AZITO_ALLOWED_ORIGINS."
  fi
  echo ""
  echo "  ┌─────────────────────────────────────────────────┐"
  echo "  │  UI Token (save this — shown only once):        │"
  echo "  │                                                 │"
  echo "  │  ${UI_TOKEN}  │"
  echo "  │                                                 │"
  echo "  │  Use this token to authenticate in the browser. │"
  echo "  │  To show again: azito token show                │"
  echo "  └─────────────────────────────────────────────────┘"
  echo ""
else
  echo ".env already exists, skipping token generation."
fi

# Install CLI wrapper
INSTALL_STAGE="CLI wrapper installation"
mkdir -p "$BIN_DIR"
cat > "${BIN_DIR}/azito" <<'WRAPPER'
#!/bin/bash
set -euo pipefail

AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"
CURRENT="${AZITO_PREFIX}/hub/current"

if [ ! -d "$CURRENT" ]; then
  echo "ERROR: AZITO not found at ${CURRENT}" >&2
  echo "Run install.sh first." >&2
  exit 1
fi

# v0.14 and later carry their own commands, so this file does not change with them.
if [ -f "${CURRENT}/cli.sh" ]; then
  exec bash "${CURRENT}/cli.sh" "$@"
fi

case "${1:-}" in
  start)
    if [ "$(uname -s)" = "Darwin" ]; then
      # Through the service (the bundled CLI picks the launchd domain), not a second hub in the foreground beside it.
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service start
    fi
    exec "${CURRENT}/run.sh"
    ;;
  stop)
    if [ "$(uname -s)" = "Linux" ]; then
      systemctl --user stop azito 2>/dev/null || echo "Service not running or not installed"
    elif [ "$(uname -s)" = "Darwin" ]; then
      # The bundled CLI picks the launchd domain (gui/<uid>, or user/<uid> when nobody is logged in on the screen).
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service stop
    fi
    ;;
  status)
    if [ "$(uname -s)" = "Linux" ]; then
      systemctl --user status azito --no-pager 2>/dev/null || echo "Service not installed"
    elif [ "$(uname -s)" = "Darwin" ]; then
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service status
    fi
    ;;
  token)
    shift
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" token "$@"
    ;;
  misao)
    shift
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" misao "$@"
    ;;
  service)
    shift
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service "$@"
    ;;
  version)
    if [ -f "${CURRENT}/version.txt" ]; then
      head -1 "${CURRENT}/version.txt"
    else
      echo "dev"
    fi
    ;;
  *)
    echo "Usage: azito {start|stop|status|token show|token rotate|misao status|misao install|misao update|misao start|service status|service reload|version}"
    ;;
esac
WRAPPER
chmod +x "${BIN_DIR}/azito"
echo "CLI installed at ${BIN_DIR}/azito"

# Check PATH
case ":$PATH:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "WARNING: ${BIN_DIR} is not in your PATH."
    echo "Add it to your shell profile:"
    echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc"
    echo ""
    ;;
esac

# misao service
# The pane server is its own service, separate from the hub: stopping misao closes every
# pane, so the hub's restarts and updates must never take it down with them. The bundled
# CLI unpacks it into ${PREFIX}/misao/<version>/, installs the unit, starts it and writes
# MISAO_SOCKET to the hub .env (which the hub service reads when it starts below).
MISAO_INSTALLED=true
INSTALL_STAGE="misao service installation"
if [ "$NO_SERVICE" = true ]; then
  MISAO_INSTALLED=false
  echo "Skipping the misao service (--no-service). Install it later with: azito misao install"
else
  echo "Installing the misao service..."
  if ! "${INSTALL_DIR}/node" "${INSTALL_DIR}/azito-hub.cjs" misao install --prefix "$PREFIX"; then
    MISAO_INSTALLED=false
    echo "" >&2
    echo "WARNING: the misao service could not be installed (see the error above)." >&2
    echo "  AZITO is installed, but its panes need misao. Fix the problem and run:" >&2
    echo "    azito misao install" >&2
  fi
fi

# register_hub_service_launchd — loads the hub's LaunchAgent through the bundled CLI, which bootstraps it into gui/<uid>
# when that domain exists and into user/<uid> when nobody is logged in on the screen (a Mac installed over SSH, #366).
# `service reload` boots out a job that is already loaded and bootstraps it again, so the plist just written is the one
# that runs (and a job macOS loaded by itself is never loaded twice). A failure is reported and fails the install.
register_hub_service_launchd() {
  if ! "${INSTALL_DIR}/node" "${INSTALL_DIR}/azito-hub.cjs" service reload; then
    echo "" >&2
    echo "ERROR: the AZITO launchd service could not be loaded (see the error above)." >&2
    echo "  The files are installed. Fix the problem and run: azito service start" >&2
    return 1
  fi
}

# Service setup
INSTALL_STAGE="hub service setup"
if [ "$NO_SERVICE" = true ]; then
  echo "Skipping service setup (--no-service)."
elif [ "$PLATFORM" = "linux" ]; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  install_template "${INSTALL_DIR}/deploy/azito-release.service" "${UNIT_DIR}/azito.service"

  loginctl enable-linger "$(whoami)" 2>/dev/null || true
  systemctl --user daemon-reload
  systemctl --user enable azito
  systemctl --user start azito

  sleep 2
  if curl -sf http://localhost:3001/ >/dev/null 2>&1; then
    echo "AZITO is running at http://localhost:3001/"
  else
    echo "Service started but health check failed. Check logs:"
    echo "  journalctl --user -u azito -f"
  fi

elif [ "$PLATFORM" = "darwin" ]; then
  PLIST_DIR="$HOME/Library/LaunchAgents"
  mkdir -p "$PLIST_DIR"
  install_template "${INSTALL_DIR}/deploy/com.azito.hub.plist" "${PLIST_DIR}/com.azito.hub.plist"

  register_hub_service_launchd || fail "launchd service setup failed"
  echo "AZITO launchd service loaded."
  echo "Logs: ${PREFIX}/hub/azito.log"
fi

echo ""
echo "Installation complete!"
echo ""
echo "  Start:   azito start     (or let the service auto-start)"
echo "  Status:  azito status"
echo "  Token:   azito token show"
echo "  misao:   azito misao status$([ "$MISAO_INSTALLED" = true ] || echo "   (not installed yet: azito misao install)")"
echo "  Version: azito version"
