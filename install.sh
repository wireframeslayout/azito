#!/bin/bash
set -eEuo pipefail

INSTALL_STAGE="initialization"
installer_error() {
  local status="$1" line="$2"
  [ "${BASH_SUBSHELL:-0}" -eq 0 ] || return "$status"
  printf 'ERROR: %s failed at line %s.\n' "$INSTALL_STAGE" "$line" >&2
  exit "$status"
}
trap 'installer_error "$?" "$LINENO"' ERR

# AZITO Hub Installer
# Usage: ./install.sh [--version <tag>] [--prefix <dir>] [--no-service] [--yes]

VERSION=""
PREFIX="$HOME/.azito"
NO_SERVICE=false
# Why the services are left out was said already: not because of --no-service.
SERVICE_REASON_GIVEN=false
YES=false
REPO="wireframeslayout/azito"
TMPDIR_INSTALL=""
ENV_TMP=""
STAGED_DIR=""
SERVICE_CHECK_TMP=""

cleanup_install() {
  if [ -n "$ENV_TMP" ]; then rm -f "$ENV_TMP"; fi
  if [ -n "$STAGED_DIR" ]; then rm -rf "$STAGED_DIR"; fi
  if [ -n "$TMPDIR_INSTALL" ]; then rm -rf "$TMPDIR_INSTALL"; fi
  if [ -n "$SERVICE_CHECK_TMP" ]; then rm -f "$SERVICE_CHECK_TMP"; fi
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
REQUESTED_VERSION="$VERSION"
while [ "$PREFIX" != "/" ] && [[ "$PREFIX" == */ ]]; do PREFIX="${PREFIX%/}"; done
case "$PREFIX" in /*) ;; *) PREFIX="$(pwd -P)/${PREFIX}" ;; esac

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
  if [ "$default" = "y" ]; then
    hint="[Y/n]"
  else
    hint="[y/N]"
  fi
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

# Report template drift without changing an existing user-owned service file.
report_service_template_difference() {
  local service_file="$1" service_template="$2"
  SERVICE_CHECK_TMP=$(mktemp "${TMPDIR:-/tmp}/azito-service.XXXXXX")
  if sed "s|__AZITO_PREFIX__|${PREFIX}|g" "$service_template" > "$SERVICE_CHECK_TMP" \
    && ! cmp -s "$service_file" "$SERVICE_CHECK_TMP"; then
    echo "Existing service configuration differs from the bundled template; leaving it unchanged."
  fi
  rm -f "$SERVICE_CHECK_TMP"
  SERVICE_CHECK_TMP=""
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
  local output_file="$1" tailscale_pid status
  "$TAILSCALE_BIN" status --self --json > "$output_file" 2>/dev/null &
  tailscale_pid=$!
  for _ in 1 2 3 4 5; do
    if ! kill -0 "$tailscale_pid" 2>/dev/null; then
      if wait "$tailscale_pid" 2>/dev/null; then return 0; else return $?; fi
    fi
    sleep 1
  done
  {
    kill -TERM "$tailscale_pid" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      if ! kill -0 "$tailscale_pid" 2>/dev/null; then break; fi
      sleep 1
    done
    kill -KILL "$tailscale_pid" 2>/dev/null || true
    wait "$tailscale_pid" 2>/dev/null || status=$?
  } 2>/dev/null
  return "${status:-124}"
}

# Refuse root
if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: Do not run this installer as root." >&2
  echo "Install as a regular user; the service runs under your account." >&2
  fail "installer cannot run as root"
fi

# env_value <value> — the value as hub/.env has to carry it so that run.sh (sh `.`), systemd's EnvironmentFile, node and the
# hub's own reader all get it back unchanged: nothing is expanded in single quotes; double quotes serve a value with a `'`
# that sh would leave alone in them. Fails for a value neither form can carry. (formatEnvValue in the hub is the same rule.)
env_value() {
  case "$1" in *$'\n'*|*$'\r'*) return 1 ;; esac
  case "$1" in
    *"'"*)
      case "$1" in *[\"\$\`\\]*) return 1 ;; esac
      printf '"%s"' "$1"
      ;;
    *) printf "'%s'" "$1" ;;
  esac
}

# Record the current pointer before resolving a release. A complete version is
# repaired in place; an incomplete version is replaced only after staging.
CURRENT="${PREFIX}/hub/current"
ENV_FILE="${PREFIX}/hub/.env"
BIN_DIR="$HOME/.local/bin"
DEFAULT_PREFIX=$(LC_ALL=C printf '%q' "$PREFIX")
CLI_PATH="${BIN_DIR}/azito"
CLI_NEEDS_INSTALL=false

# Resolve the real prefix even when its last directories have not been created
# yet. This makes a symlinked ~/.azito and a trailing slash the same install.
canonicalize_prefix() {
  local candidate="$1" suffix=""
  while [ ! -e "$candidate" ]; do
    suffix="/$(basename "$candidate")${suffix}"
    candidate=$(dirname "$candidate")
  done
  printf '%s%s\n' "$(cd "$candidate" && pwd -P)" "$suffix"
}

is_legacy_cli_wrapper() {
  local file="$1"
  grep -q '# v0.14 and later carry their own commands' "$file" 2>/dev/null || {
    # This is an exact source marker in a legacy wrapper, not a shell expression to evaluate.
    # shellcheck disable=SC2016
    grep -Fq 'AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"' "$file" 2>/dev/null \
      && grep -Fq 'Usage: azito {' "$file" 2>/dev/null
  }
}

HOME_AZITO_REAL=$(canonicalize_prefix "$HOME/.azito")
PREFIX_REAL=$(canonicalize_prefix "$PREFIX")
PREFIX_REAL_MARKER=$(LC_ALL=C printf '%q' "$PREFIX_REAL")
if [ -L "$CLI_PATH" ] || { [ -e "$CLI_PATH" ] && [ ! -x "$CLI_PATH" ]; }; then
  CLI_PATH="${PREFIX}/bin/azito"
  CLI_NEEDS_INSTALL=true
elif [ -x "$CLI_PATH" ]; then
  if grep -q '^# AZITO install prefix:' "$CLI_PATH" 2>/dev/null; then
    if ! grep -Fxq "# AZITO install prefix real: ${PREFIX_REAL_MARKER}" "$CLI_PATH" 2>/dev/null \
      && ! grep -Fxq "# AZITO install prefix: ${DEFAULT_PREFIX}" "$CLI_PATH" 2>/dev/null; then
      CLI_PATH="${PREFIX}/bin/azito"
    fi
  elif is_legacy_cli_wrapper "$CLI_PATH"; then
    # v0.14+ wrappers without a marker and the recognizable v0.13 wrapper both
    # belong to the default ~/.azito install. Keep the common install at
    # ~/.local/bin even when the prefix is spelled through a symlink.
    if [ "$PREFIX_REAL" != "$HOME_AZITO_REAL" ] && [ -d "$HOME/.azito/hub/current" ]; then
      CLI_PATH="${PREFIX}/bin/azito"
    else
      CLI_NEEDS_INSTALL=true
    fi
  else
    # The file is not ours. Preserve it even when the selected hub is partial;
    # place this install's wrapper beside its own prefix.
    CLI_PATH="${PREFIX}/bin/azito"
    CLI_NEEDS_INSTALL=true
  fi
else
  CLI_NEEDS_INSTALL=true
fi
if [ "$CLI_PATH" != "${BIN_DIR}/azito" ] && { [ ! -x "$CLI_PATH" ] || {
  ! grep -Fxq "# AZITO install prefix real: ${PREFIX_REAL_MARKER}" "$CLI_PATH" 2>/dev/null \
    && ! grep -Fxq "# AZITO install prefix: ${DEFAULT_PREFIX}" "$CLI_PATH" 2>/dev/null
}; }; then
  CLI_NEEDS_INSTALL=true
fi
CURRENT_VERSION=""
REPAIR_ONLY=false
if [ -L "$CURRENT" ]; then
  POINTER_VERSION=$(basename "$(readlink "$CURRENT")")
  if [[ "$POINTER_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
    CURRENT_VERSION="$POINTER_VERSION"
  fi
fi
CURRENT_COMPLETE=false
if [ -L "$CURRENT" ] && [ -d "$CURRENT" ] \
  && [ -x "${CURRENT}/node" ] \
  && [ -f "${CURRENT}/azito-hub.cjs" ] \
  && [ -f "${CURRENT}/version.txt" ] \
  && [ -f "${CURRENT}/run.sh" ] \
  && [ -f "${CURRENT}/deploy/azito-release.service" ] \
  && [ -f "${CURRENT}/deploy/com.azito.hub.plist" ]; then
  CURRENT_COMPLETE=true
  if [ -z "$CURRENT_VERSION" ]; then CURRENT_VERSION=$(sed -n '1p' "${CURRENT}/version.txt"); fi
fi

CURRENT_IS_REAL_DIR=false
if [ -e "$CURRENT" ] && [ ! -L "$CURRENT" ]; then
  if [ -d "$CURRENT" ]; then CURRENT_IS_REAL_DIR=true; fi
fi
if [ "$CURRENT_IS_REAL_DIR" = true ]; then
  fail "${CURRENT} is a real directory, not a symlink; move it aside before installing"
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

if [ "$PLATFORM" = "linux" ]; then
  HUB_SERVICE_FILE="$HOME/.config/systemd/user/azito.service"
  MISAO_SERVICE_FILE="$HOME/.config/systemd/user/azito-misao.service"
else
  HUB_SERVICE_FILE="$HOME/Library/LaunchAgents/com.azito.hub.plist"
  MISAO_SERVICE_FILE="$HOME/Library/LaunchAgents/com.azito.misao.plist"
fi

# bundle_has <major> <minor> — whether the version that is or will be installed is that one or a later one. A bundle that does
# not know a command of the CLI starts a hub instead of refusing it: `misao` came with v0.11, `service` with v0.12.
bundle_has() {
  local version="${VERSION:-$CURRENT_VERSION}" major minor
  version="${version#v}"
  major="${version%%.*}"
  minor="${version#*.}"
  minor="${minor%%.*}"
  case "${major}${minor}" in ''|*[!0-9]*) return 1 ;; esac
  [ "$major" -gt "$1" ] || { [ "$major" -eq "$1" ] && [ "$minor" -ge "$2" ]; }
}

# hub_setting <name> — what the settings file of this prefix's hub gives it, without quotes; empty when it gives nothing.
hub_setting() {
  local file="$ENV_FILE"
  [ -f "$file" ] || file="${INSTALL_DIR}/.env"
  [ -f "$file" ] || return 0
  sed -n "s/^$1=[\"']\{0,1\}\([^\"'#[:space:]]*\).*$/\1/p" "$file" | tail -1
}

# hub_port — the port the hub of this prefix listens on.
hub_port() {
  local port
  port=$(hub_setting PORT)
  case "$port" in ''|*[!0-9]*) port=3001 ;; esac
  printf '%s' "$port"
}

# hub_url — where the hub of this prefix answers: the address it is set to listen on, or this machine.
hub_url() {
  local host
  host=$(hub_setting AZITO_BIND)
  case "$host" in
    ''|127.0.0.1) host=localhost ;;
    *:*) host="[${host}]" ;;
  esac
  printf 'http://%s:%s/' "$host" "$(hub_port)"
}

# hub_service_active — whether the hub's service runs now.
hub_service_active() {
  if [ ! -f "$HUB_SERVICE_FILE" ]; then return 1; fi
  if [ "$PLATFORM" = "linux" ]; then
    systemctl --user is-active azito >/dev/null 2>&1
  else
    bundle_has 0 12 && "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service status 2>/dev/null | grep -q '(active)'
  fi
}

# hub_service_runs — whether it runs now and starts by itself at the next login too.
hub_service_runs() {
  hub_service_active && { [ "$PLATFORM" != "linux" ] || systemctl --user is-enabled azito >/dev/null 2>&1; }
}

registered_hub_prefix() {
  local definition="$1" line target=""
  if [ "$PLATFORM" = "linux" ]; then
    while IFS= read -r line; do
      case "$line" in ExecStart=*)
        target="${line#ExecStart=}"
        target="${target#\"}"; target="${target%\"}"
        case "$target" in */hub/current/run.sh) printf '%s\n' "${target%/hub/current/run.sh}"; return 0 ;; esac
        return 1
      esac
    done < "$definition"
    return 1
  fi
  target=$(sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/s#.*<string>\(.*\)</string>.*#\1#p' "$definition" | sed -n '1p')
  case "$target" in */hub/current/run.sh) printf '%s\n' "${target%/hub/current/run.sh}" ;; *) return 1 ;; esac
}

service_definition_matches_prefix() {
  local registered registered_real
  registered=$(registered_hub_prefix "$HUB_SERVICE_FILE") || {
    echo "The registered AZITO service location in ${HUB_SERVICE_FILE} cannot be confirmed; leaving it unchanged and not operating it." >&2
    return 1
  }
  registered_real=$(canonicalize_prefix "$registered")
  if [ "$registered_real" != "$PREFIX_REAL" ]; then
    echo "The AZITO service is registered for ${registered_real}, not this install at ${PREFIX_REAL}; no service action was taken." >&2
    return 1
  fi
}

if [ "$CURRENT_COMPLETE" = true ]; then
  if [ -n "$REQUESTED_VERSION" ] && [ "$REQUESTED_VERSION" != "$CURRENT_VERSION" ]; then
    echo "AZITO ${CURRENT_VERSION} is already installed. This installer will not switch versions."
    echo "Update from Settings → System."
    exit 0
  fi
  if [ "$NO_SERVICE" != true ] && ! VERSION="" bundle_has 0 12; then
    echo "AZITO ${CURRENT_VERSION} is too old for this installer to look after its services; they are left as they are."
    echo "Update from Settings → System."
    NO_SERVICE=true
    SERVICE_REASON_GIVEN=true
  fi
  # Nothing is missing: nothing is touched. `--no-service` does not ask for the services.
  if { [ -f "$ENV_FILE" ] || [ -f "${CURRENT}/.env" ]; } && [ -x "$CLI_PATH" ] && [ "$CLI_NEEDS_INSTALL" = false ] \
    && { [ "$NO_SERVICE" = true ] || { [ -f "$MISAO_SERVICE_FILE" ] && hub_service_runs; }; }; then
    echo "AZITO is already installed at ${CURRENT}"
    echo "  Version: ${CURRENT_VERSION}"
    exit 0
  fi
fi

# Said before anything is downloaded or made: a new hub/.env has to name the data folder under this prefix.
if [ ! -f "$ENV_FILE" ] && [ ! -f "${CURRENT}/.env" ] && ! env_value "${PREFIX}/data" >/dev/null; then
  fail "the prefix cannot be written to hub/.env: it has a line break, or a ' together with one of \" \$ \` \\. Choose another --prefix: ${PREFIX}"
fi

# Resolve version
if [ "$CURRENT_COMPLETE" = true ]; then
  VERSION="$CURRENT_VERSION"
  REPAIR_ONLY=true
elif [ -z "$VERSION" ] && [ -n "$CURRENT_VERSION" ]; then
  VERSION="$CURRENT_VERSION"
elif [ -z "$VERSION" ]; then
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
SERVICE_MODE="misao and the hub, registered and started"
if [ "$NO_SERVICE" = true ]; then SERVICE_MODE="skip"; fi
echo "  Service:      ${SERVICE_MODE}"
if [ "$REPAIR_ONLY" = true ]; then echo "  Already installed: only what is missing is added."; fi
echo ""

# ── Preflight: host dependencies ──
# Node and misao (the pane server) are bundled. AZITO runs git worktrees on the
# host, so git must exist. tmux and Tailscale are optional: tmux only matters if
# you want tmux windows next to misao ones; Tailscale gives remote access + push.
INSTALL_STAGE="host preflight"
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

TAILSCALE_BIN="$(find_tailscale || true)"
if [ -z "$TAILSCALE_BIN" ]; then
  echo ""
  echo "Tailscale is not installed (optional)."
  echo "  It is what lets you reach AZITO from other devices and enables push"
  echo "  notifications over HTTPS. Without it AZITO only serves 127.0.0.1."
  if [ "$PLATFORM" = "linux" ] && confirm "Install Tailscale now (runs the official installer with sudo)?" n; then
    if curl -fsSL https://tailscale.com/install.sh | sh; then
      TAILSCALE_BIN="$(find_tailscale || true)"
      if [ -n "$TAILSCALE_BIN" ]; then
        echo "Tailscale installed. Run 'sudo tailscale up --ssh' afterwards to join your tailnet."
      else
        echo "WARNING: Tailscale install did not complete; continuing without it." >&2
      fi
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

# owned_by_me <path> — whether it is this user's.
owned_by_me() {
  [ -O "$1" ]
}

# process_is_gone <pid> — true only when it is shown that no process has the number. A signal that is not permitted is another
# user's process, and a `ps` that cannot even see this one says nothing.
process_is_gone() {
  local error
  ps -p "$$" >/dev/null 2>&1 || return 1
  if ps -p "$1" >/dev/null 2>&1; then return 1; fi
  error=$(LC_ALL=C; kill -0 "$1" 2>&1) && return 1
  case "$error" in *"No such process"*) return 0 ;; *) return 1 ;; esac
}

# remove_stale_staging — what an install that was killed left behind. A folder goes only when it has this installer's own name
# (.staging-<release tag>-<pid>), is this user's and no process of that number runs; a link is left as it is. Tidying is not
# what was asked for: what cannot be removed is said and left.
remove_stale_staging() {
  local dir
  for dir in "${PREFIX}"/hub/.staging-*; do
    if [ ! -d "$dir" ] || [ -L "$dir" ]; then continue; fi
    [[ "${dir##*/}" =~ ^\.staging-v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?-([0-9]+)$ ]] || continue
    owned_by_me "$dir" || continue
    process_is_gone "${BASH_REMATCH[2]}" || continue
    if rm -rf -- "$dir"; then
      echo "Removed what an interrupted install left: ${dir}"
    else
      echo "WARNING: could not remove what an interrupted install left: ${dir}" >&2
    fi
  done
}
remove_stale_staging

# Keep the release pipeline in separate steps. macOS ships Bash 3.2, whose
# line reporting from a single long installer block is unreliable in traps.
download_release() {
  INSTALL_STAGE="download"
  TMPDIR_INSTALL=$(mktemp -d)
  echo "Downloading ${TARBALL}..."
  curl -fsSL -o "${TMPDIR_INSTALL}/${TARBALL}" "${DOWNLOAD_URL}/${TARBALL}"
  curl -fsSL -o "${TMPDIR_INSTALL}/SHA256SUMS" "${DOWNLOAD_URL}/SHA256SUMS"
}

verify_release() {
  INSTALL_STAGE="checksum verification"
  echo "Verifying SHA256..."
  EXPECTED=$(grep -F "${TARBALL}" "${TMPDIR_INSTALL}/SHA256SUMS" | awk -v name="$TARBALL" '$2 == name { print $1; exit }' || true)
  if [ -z "$EXPECTED" ]; then fail "${TARBALL} not found in SHA256SUMS"; fi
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
}

extract_release() {
  INSTALL_STAGE="extract"
  INSTALL_DIR="${PREFIX}/hub/${VERSION}"
  STAGED_DIR="${PREFIX}/hub/.staging-${VERSION}-$$"
  mkdir -p "$STAGED_DIR"
  echo "Extracting to temporary directory..."
  tar xzf "${TMPDIR_INSTALL}/${TARBALL}" -C "$STAGED_DIR"
  if [ ! -x "${STAGED_DIR}/node" ] || [ ! -f "${STAGED_DIR}/azito-hub.cjs" ] \
    || [ ! -f "${STAGED_DIR}/version.txt" ] || [ ! -f "${STAGED_DIR}/run.sh" ] \
    || [ ! -f "${STAGED_DIR}/deploy/azito-release.service" ] \
    || [ ! -f "${STAGED_DIR}/deploy/com.azito.hub.plist" ]; then
    fail "downloaded bundle is incomplete"
  fi
}

replace_release() {
  INSTALL_STAGE="release replacement"
  if [ -L "$CURRENT" ] && [ -f "${CURRENT}/.env" ] && [ ! -f "$ENV_FILE" ] && [ ! -f "${STAGED_DIR}/.env" ]; then
    cp -p "${CURRENT}/.env" "${STAGED_DIR}/.env"
  fi
  if [ -e "$INSTALL_DIR" ]; then
    BROKEN_DIR="${INSTALL_DIR}.broken-$(date +%Y%m%d%H%M%S)-$$"
    mv "$INSTALL_DIR" "$BROKEN_DIR"
    echo "Moved incomplete version to ${BROKEN_DIR}."
  fi
  mv "$STAGED_DIR" "$INSTALL_DIR"
  STAGED_DIR=""
  if [ "$PLATFORM" = "darwin" ]; then xattr -dr com.apple.quarantine "$INSTALL_DIR" 2>/dev/null || true; fi
  # `-n` replaces a symlink at the destination itself, including a directory link.
  ln -sfn "$INSTALL_DIR" "$CURRENT"
  CURRENT_TARGET=$(readlink "$CURRENT" || true)
  if [ "$CURRENT_TARGET" != "$INSTALL_DIR" ]; then fail "could not point ${CURRENT} at ${INSTALL_DIR}"; fi
  echo "Symlinked ${PREFIX}/hub/current → ${INSTALL_DIR}"
}

# Download and replace only an incomplete or absent bundle. Complete installs
# take the repair path below without consulting or switching to a newer release.
INSTALL_DIR="${CURRENT}"
if [ "$REPAIR_ONLY" != true ]; then
  download_release
  verify_release
  extract_release
  replace_release
fi

# Create data directory
INSTALL_STAGE="data directory setup"
DATA_DIR="${PREFIX}/data"
if [ "$CURRENT_COMPLETE" != true ] && [ ! -d "$DATA_DIR" ]; then
  mkdir -p "$DATA_DIR"
  chmod 700 "$DATA_DIR"
fi

# Generate .env in a stable location (not inside versioned directory)
INSTALL_STAGE="configuration creation"
ENV_FILE="${PREFIX}/hub/.env"
if [ -z "$TMPDIR_INSTALL" ]; then TMPDIR_INSTALL=$(mktemp -d); fi
if [ ! -f "$ENV_FILE" ] && [ ! -f "${INSTALL_DIR}/.env" ]; then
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
      echo "WARNING: Tailscale is installed but its DNS name is unavailable; continuing without Tailscale settings." >&2
      echo "  Enable MagicDNS and HTTPS in the Tailscale admin console, then run: tailscale serve --bg 3001" >&2
      echo "  Set AZITO_PUBLIC_URL=https://<your-host>.ts.net in ${ENV_FILE} and restart the hub service." >&2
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
  fi
  if [ -n "$TS_DNS" ]; then
    ALLOWED_ORIGINS="${ALLOWED_ORIGINS},https://${TS_DNS},http://${TS_DNS}:3001"
  fi

  DATA_DIR_VALUE=$(env_value "$DATA_DIR")
  ENV_TMP=$(mktemp "${PREFIX}/hub/.env.tmp.XXXXXX")
  cat > "$ENV_TMP" <<ENVEOF
AZITO_DATA_DIR=${DATA_DIR_VALUE}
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
  if service_definition_matches_prefix >/dev/null 2>&1 && hub_service_runs; then
    echo "A new .env was created. The running hub uses this token once it is restarted."
  fi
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
  echo "  │  To show again: ${CLI_PATH} token show           │"
  echo "  └─────────────────────────────────────────────────┘"
  echo ""
else
  if [ -f "$ENV_FILE" ]; then
    echo ".env already exists, skipping token generation."
  else
    echo "${INSTALL_DIR}/.env already exists, leaving it in place."
  fi
fi

# Install CLI wrapper
INSTALL_STAGE="CLI wrapper installation"
CLI_WRITE_ALLOWED=true
CLI_WRITE_REASON=""
if [ -L "$CLI_PATH" ]; then
  CLI_WRITE_ALLOWED=false
  CLI_WRITE_REASON="it is a symbolic link"
elif [ -e "$CLI_PATH" ]; then
  if [ ! -f "$CLI_PATH" ] || [ ! -x "$CLI_PATH" ]; then
    CLI_WRITE_ALLOWED=false
    CLI_WRITE_REASON="it is not an executable regular file"
  elif grep -q '^# AZITO install prefix:' "$CLI_PATH" 2>/dev/null; then
    if ! grep -Fxq "# AZITO install prefix real: ${PREFIX_REAL_MARKER}" "$CLI_PATH" 2>/dev/null \
      && ! grep -Fxq "# AZITO install prefix: ${DEFAULT_PREFIX}" "$CLI_PATH" 2>/dev/null; then
      CLI_WRITE_ALLOWED=false
      CLI_WRITE_REASON="it belongs to another AZITO prefix"
    fi
  elif ! is_legacy_cli_wrapper "$CLI_PATH"; then
    CLI_WRITE_ALLOWED=false
    CLI_WRITE_REASON="it is not a recognized AZITO wrapper"
  fi
fi

if [ "$CLI_WRITE_ALLOWED" = true ] && { [ "$CLI_NEEDS_INSTALL" = true ] || [ "$CURRENT_COMPLETE" != true ]; }; then
mkdir -p "$(dirname "$CLI_PATH")"
CLI_TMP=$(mktemp "$(dirname "$CLI_PATH")/.azito-cli.XXXXXX")
cat > "$CLI_TMP" <<WRAPPER
#!/bin/bash
set -euo pipefail
# AZITO install prefix: ${DEFAULT_PREFIX}
# AZITO install prefix real: ${PREFIX_REAL_MARKER}

AZITO_PREFIX="\${AZITO_PREFIX:-}"
if [ -z "\$AZITO_PREFIX" ]; then
  AZITO_PREFIX=${DEFAULT_PREFIX}
fi
CURRENT="\${AZITO_PREFIX}/hub/current"

if [ ! -d "\$CURRENT" ]; then
  echo "ERROR: AZITO not found at \${CURRENT}" >&2
  echo "Run install.sh first." >&2
  exit 1
fi

# v0.14 and later carry their own commands, so this file does not change with them.
if [ -f "\${CURRENT}/cli.sh" ]; then
  exec bash "\${CURRENT}/cli.sh" "\$@"
fi

# The service has one name on a machine, and the versions this part runs do not check whose it is.
require_own_service() {
  local definition target registered
  if [ "\$(uname -s)" = "Linux" ]; then
    definition="\$HOME/.config/systemd/user/azito.service"
  else
    definition="\$HOME/Library/LaunchAgents/com.azito.hub.plist"
  fi
  if [ ! -f "\$definition" ]; then
    echo "Service not installed"
    exit 0
  fi
  if [ "\$(uname -s)" = "Linux" ]; then
    target=\$(sed -n 's/^ExecStart=//p' "\$definition")
  else
    target=\$(sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/s#.*<string>\(.*\)</string>.*#\1#p' "\$definition")
  fi
  target="\${target%%\$'\n'*}"
  registered=\$(cd "\${target%/run.sh}" 2>/dev/null && pwd -P) || registered=""
  if [ "\$registered" != "\$(cd "\$CURRENT" && pwd -P)" ]; then
    echo "The AZITO service is registered for \${target:-an unknown location}, not this install at \${AZITO_PREFIX}; nothing was done." >&2
    exit 1
  fi
}

case "\${1:-}" in
  start)
    if [ "\$(uname -s)" = "Darwin" ]; then
      # Through the service (the bundled CLI picks the launchd domain), not a second hub in the foreground beside it.
      require_own_service
      exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" service start
    fi
    exec "\${CURRENT}/run.sh"
    ;;
  stop)
    require_own_service
    if [ "\$(uname -s)" = "Linux" ]; then
      systemctl --user stop azito 2>/dev/null || echo "Service not running or not installed"
    elif [ "\$(uname -s)" = "Darwin" ]; then
      # The bundled CLI picks the launchd domain (gui/<uid>, or user/<uid> when nobody is logged in on the screen).
      exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" service stop
    fi
    ;;
  status)
    require_own_service
    if [ "\$(uname -s)" = "Linux" ]; then
      systemctl --user status azito --no-pager 2>/dev/null || echo "Service not installed"
    elif [ "\$(uname -s)" = "Darwin" ]; then
      exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" service status
    fi
    ;;
  token)
    shift
    exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" token "\$@"
    ;;
  misao)
    shift
    exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" misao "\$@"
    ;;
  service)
    shift
    case "\${1:-}" in start|stop|restart|reload|status) require_own_service ;; esac
    exec "\${CURRENT}/node" "\${CURRENT}/azito-hub.cjs" service "\$@"
    ;;
  version)
    if [ -f "\${CURRENT}/version.txt" ]; then
      head -1 "\${CURRENT}/version.txt"
    else
      echo "dev"
    fi
    ;;
  *)
    echo "Usage: azito {start|stop|status|token show|token rotate|misao status|misao install|misao update|misao start|service status|service reload|version}"
    ;;
esac
WRAPPER
chmod +x "$CLI_TMP"
mv -f "$CLI_TMP" "$CLI_PATH"
echo "CLI installed at ${CLI_PATH}"
elif [ "$CLI_WRITE_ALLOWED" = true ]; then
  echo "CLI already exists at ${CLI_PATH}, leaving it in place."
else
  echo "WARNING: could not install the CLI at ${CLI_PATH}: ${CLI_WRITE_REASON}." >&2
  if [ -f "${CURRENT}/cli.sh" ]; then
    printf '  Use this installation directly: bash %q <command> [arguments]\n' "${CURRENT}/cli.sh" >&2
  else
    printf '  Use this installation directly: %q\n' "${CURRENT}/run.sh" >&2
  fi
fi

if [ "$CLI_PATH" != "${BIN_DIR}/azito" ]; then
  echo "Use this installation with: ${CLI_PATH}"
fi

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
MISAO_ADDED=false
INSTALL_STAGE="misao service installation"
if ! bundle_has 0 11; then
  MISAO_INSTALLED=false
  [ "$SERVICE_REASON_GIVEN" = true ] || echo "AZITO ${VERSION} does not include misao."
elif [ "$NO_SERVICE" = true ]; then
  MISAO_INSTALLED=false
  [ "$SERVICE_REASON_GIVEN" = true ] || echo "Skipping the misao service (--no-service). Install it later with: ${CLI_PATH} misao install"
elif [ "$REPAIR_ONLY" = true ] && [ -f "$MISAO_SERVICE_FILE" ]; then
  echo "The misao service is already set up; leaving it unchanged."
else
  # The setup writes the socket into hub/.env, which run.sh then reads INSTEAD of a .env in the version's folder: the
  # settings are taken along first.
  if [ ! -f "$ENV_FILE" ] && [ -f "${INSTALL_DIR}/.env" ]; then
    ENV_TMP=$(mktemp "${PREFIX}/hub/.env.tmp.XXXXXX")
    cat "${INSTALL_DIR}/.env" > "$ENV_TMP"
    mv "$ENV_TMP" "$ENV_FILE"
    echo "Your settings were copied from ${INSTALL_DIR}/.env to ${ENV_FILE}, which AZITO reads from now on."
  fi
  echo "Installing the misao service..."
  if "${INSTALL_DIR}/node" "${INSTALL_DIR}/azito-hub.cjs" misao install --prefix "$PREFIX"; then
    MISAO_ADDED=true
  else
    MISAO_INSTALLED=false
    echo "" >&2
    echo "WARNING: the misao service could not be installed (see the error above)." >&2
    echo "  AZITO is installed, but its panes need misao. Fix the problem and run:" >&2
    echo "    ${CLI_PATH} misao install" >&2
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
    echo "  The files are installed. Fix the problem and run: ${CLI_PATH:-azito} service start" >&2
    return 1
  fi
}

# keep_or_install_service_file <template> — a file that is there may hold the user's own lines, so it is never written over.
keep_or_install_service_file() {
  mkdir -p "$(dirname "$HUB_SERVICE_FILE")"
  if [ -f "$HUB_SERVICE_FILE" ]; then
    echo "Existing service configuration preserved."
    report_service_template_difference "$HUB_SERVICE_FILE" "$1"
  else
    install_template "$1" "$HUB_SERVICE_FILE"
  fi
}

# say_running_hub_is_kept — a running hub is never restarted here: what was changed under it is used from its next start.
say_running_hub_is_kept() {
  echo "The AZITO service is already running; it was not restarted."
  if [ "$REPAIR_ONLY" != true ] || [ "$MISAO_ADDED" = true ]; then
    echo "  Restart it when your work allows, to use what was just installed (${VERSION}):"
    echo "    ${CLI_PATH} service reload"
  fi
}

# hub_answers — something that takes the connection and says nothing is not a hub, and must not hold the installer.
hub_answers() {
  curl -sf --connect-timeout 3 --max-time 10 "$HUB_URL" >/dev/null 2>&1
}

# wait_for_hub <seconds> — the first start creates the database, so the hub is given time; returns as soon as it answers.
wait_for_hub() {
  local deadline=$((SECONDS + $1))
  while ! hub_answers; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 1
  done
}

# Service setup
INSTALL_STAGE="hub service setup"
HUB_URL=$(hub_url)
if [ "$NO_SERVICE" != true ] && ! hub_service_active && hub_answers; then
  echo "WARNING: a hub that is not the AZITO service already answers at ${HUB_URL}." >&2
  echo "  The service was not registered. Stop that hub, then run install.sh again." >&2
  NO_SERVICE=true
  SERVICE_REASON_GIVEN=true
fi
if [ "$NO_SERVICE" = true ]; then
  [ "$SERVICE_REASON_GIVEN" = true ] || echo "The hub's service was not set up. To set it up later, run install.sh without --no-service."
elif [ "$PLATFORM" = "linux" ]; then
  keep_or_install_service_file "${INSTALL_DIR}/deploy/azito-release.service"
  if ! service_definition_matches_prefix; then
    echo "  Use ${CLI_PATH} only with this installation; the registered hub was left untouched." >&2
  else
    loginctl enable-linger "$(whoami)" 2>/dev/null || true
    if hub_service_active; then
      systemctl --user is-enabled azito >/dev/null 2>&1 || systemctl --user enable azito
      say_running_hub_is_kept
      # Nothing was started, so there is nothing to wait for.
      if hub_answers; then
        echo "AZITO is running at ${HUB_URL}"
      else
        echo "The AZITO service runs but did not answer at ${HUB_URL}. Check logs:"
        echo "  journalctl --user -u azito -f"
      fi
    else
      systemctl --user daemon-reload
      systemctl --user enable azito
      systemctl --user start azito
      echo "Waiting for the hub to start (up to 60 seconds)..."
      if wait_for_hub 60; then
        echo "AZITO is running at ${HUB_URL}"
      else
        echo "Service started but health check failed. Check logs:"
        echo "  journalctl --user -u azito -f"
      fi
    fi
  fi
elif [ "$PLATFORM" = "darwin" ]; then
  keep_or_install_service_file "${INSTALL_DIR}/deploy/com.azito.hub.plist"
  if ! service_definition_matches_prefix; then
    echo "  Use ${CLI_PATH} only with this installation; the registered hub was left untouched." >&2
  elif hub_service_active; then
    say_running_hub_is_kept
  elif ! bundle_has 0 12; then
    fail "AZITO ${VERSION} is too old to be set up as a service by this installer; install v0.12.0 or later"
  else
    register_hub_service_launchd || fail "launchd service setup failed"
    echo "AZITO launchd service loaded."
  fi
  echo "Logs: ${PREFIX}/hub/azito.log"
fi

echo ""
echo "Installation complete!"
echo ""
  echo "  Start:   ${CLI_PATH} start     (or let the service auto-start)"
  echo "  Status:  ${CLI_PATH} status"
  echo "  Token:   ${CLI_PATH} token show"
# A bundle from before misao would start a hub on these.
if bundle_has 0 11; then
  echo "  misao:   ${CLI_PATH} misao status$([ "$MISAO_INSTALLED" = true ] || echo "   (not installed yet: ${CLI_PATH} misao install)")"
fi
echo "  Version: ${CLI_PATH} version"
