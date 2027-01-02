#!/bin/bash
set -euo pipefail

AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"
CURRENT="${AZITO_PREFIX}/hub/current"

if [ ! -d "$CURRENT" ]; then
  echo "ERROR: AZITO not found at ${CURRENT}" >&2
  echo "Run install.sh first." >&2
  exit 1
fi

# service_owner <hub|misao> <install folder> — whose the registered service of this machine is (its name is one per user):
# `absent`, `same`, `different <folder it names>` or `unknown`. The same rule as serviceOwnership.ts in the hub.
service_owner() {
  local kind="$1" own="$2" definition words word named=""
  if [ "$(uname -s)" = "Linux" ]; then
    definition="$HOME/.config/systemd/user/azito.service"
    if [ "$kind" = misao ]; then definition="$HOME/.config/systemd/user/azito-misao.service"; fi
  else
    definition="$HOME/Library/LaunchAgents/com.azito.${kind}.plist"
  fi
  if [ ! -e "$definition" ]; then echo absent; return 0; fi
  if [ "$(uname -s)" = "Linux" ]; then
    # The words of the last ExecStart=, without systemd's marks before the program, bare or in quotes.
    words=$(LC_ALL=C sed -n 's/^ExecStart=[[:space:]]*[-@:+!]*//p' "$definition" 2>/dev/null | LC_ALL=C grep -v '^[[:space:]]*$' | tail -n 1 \
      | LC_ALL=C grep -oE "\"[^\"]*\"|'[^']*'|[^[:space:]\"']+" | LC_ALL=C sed "s/^[\"']//; s/[\"']$//") || words=""
  else
    words=$(LC_ALL=C sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/s#.*<string>\(.*\)</string>.*#\1#p' "$definition" 2>/dev/null \
      | LC_ALL=C sed 's/&lt;/</g; s/&gt;/>/g; s/&amp;/\&/g') || words=""
  fi
  while IFS= read -r word; do
    # %h is the home folder to systemd.
    if [ "$(uname -s)" = "Linux" ]; then word=${word//\%h/$HOME}; fi
    case "$word" in
      /*/"$kind"/current/*|/*/"$kind"/v[0-9]*/*|/*/"$kind"/[0-9]*/*) named="${word%/"$kind"/*}"; break ;;
    esac
  done <<< "$words"
  # A specifier or a variable left in it names no folder that can be compared.
  if [ "$(uname -s)" = "Linux" ]; then case "$named" in *%*|*'$'*) named="" ;; esac; fi
  if [ -z "$named" ]; then echo unknown; return 0; fi
  named=$(cd "$named" 2>/dev/null && pwd -P || printf '%s' "$named")
  own=$(cd "$own" 2>/dev/null && pwd -P || printf '%s' "$own")
  if [ "$named" = "$own" ]; then echo same; else echo "different $named"; fi
}

# require_own_service <hub|misao> <exit code when none is registered> — goes on only for this install's own service.
require_own_service() {
  local owner
  owner=$(service_owner "$1" "$AZITO_PREFIX")
  case "$owner" in
    same) return 0 ;;
    absent) echo "The AZITO $1 service is not installed."; exit "$2" ;;
    "different "*) echo "The AZITO $1 service is registered for ${owner#different }, not this install at ${AZITO_PREFIX}; nothing was done." >&2; exit 1 ;;
    *) echo "Which install the registered AZITO $1 service belongs to cannot be read (this one is at ${AZITO_PREFIX}); nothing was done." >&2; exit 1 ;;
  esac
}

run_in_foreground() {
  echo "Running the hub in the foreground (Ctrl-C stops it)."
  exec "${CURRENT}/run.sh"
}

# For a version whose own commands do not ask whose service they operate.
guard_service() {
  case "${1:-}" in
    start)
      if [ "$(uname -s)" = "Darwin" ] && [ "$(service_owner hub "$AZITO_PREFIX")" != same ]; then run_in_foreground; fi
      ;;
    stop|restart) require_own_service hub 1 ;;
    status) require_own_service hub 0 ;;
    rollback) if [ "$(service_owner hub "$AZITO_PREFIX")" != absent ]; then require_own_service hub 0; fi ;;
    service)
      case "${2:-}" in
        status) require_own_service hub 0 ;;
        start|stop|restart|reload) require_own_service hub 1 ;;
      esac
      ;;
    misao)
      case "${2:-}" in
        install) if [ "$(service_owner misao "$AZITO_PREFIX")" != absent ]; then require_own_service misao 0; fi ;;
        start|update) require_own_service misao 1 ;;
      esac
      ;;
  esac
}

# v0.14 and later carry their own commands, so this file does not change with them.
if [ -f "${CURRENT}/cli.sh" ]; then
  if ! grep -q '^# azito: asks whose service it operates$' "${CURRENT}/cli.sh"; then guard_service "$@"; fi
  exec bash "${CURRENT}/cli.sh" "$@"
fi
guard_service "$@"

case "${1:-}" in
  start)
    if [ "$(uname -s)" = "Darwin" ]; then
      # Through the service (the bundled CLI picks the launchd domain), not a second hub in the foreground beside it.
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service start
    fi
    run_in_foreground
    ;;
  stop|restart|status)
    if [ "$(uname -s)" = "Linux" ]; then
      systemctl --user "$1" azito --no-pager
    else
      # The bundled CLI picks the launchd domain (gui/<uid>, or user/<uid> when nobody is logged in on the screen).
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service "$1"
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
  ""|help|--help)
    echo "Usage: azito {start|stop|restart|status|token show|token rotate|misao status|misao install|misao update|misao start|service status|service reload|version}"
    ;;
  *)
    echo "Usage: azito {start|stop|restart|status|token show|token rotate|misao status|misao install|misao update|misao start|service status|service reload|version}" >&2
    exit 1
    ;;
esac
