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

# The service has one name on a machine, and the versions this part runs do not check whose it is.
require_own_service() {
  local definition target registered
  if [ "$(uname -s)" = "Linux" ]; then
    definition="$HOME/.config/systemd/user/azito.service"
  else
    definition="$HOME/Library/LaunchAgents/com.azito.hub.plist"
  fi
  if [ ! -f "$definition" ]; then
    echo "Service not installed"
    exit 0
  fi
  if [ "$(uname -s)" = "Linux" ]; then
    target=$(sed -n 's/^ExecStart=//p' "$definition")
  else
    target=$(sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/s#.*<string>\(.*\)</string>.*#\1#p' "$definition")
  fi
  target="${target%%$'\n'*}"
  registered=$(cd "${target%/run.sh}" 2>/dev/null && pwd -P) || registered=""
  if [ "$registered" != "$(cd "$CURRENT" && pwd -P)" ]; then
    echo "The AZITO service is registered for ${target:-an unknown location}, not this install at ${AZITO_PREFIX}; nothing was done." >&2
    exit 1
  fi
}

case "${1:-}" in
  start)
    if [ "$(uname -s)" = "Darwin" ]; then
      # Through the service (the bundled CLI picks the launchd domain), not a second hub in the foreground beside it.
      require_own_service
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service start
    fi
    exec "${CURRENT}/run.sh"
    ;;
  stop)
    require_own_service
    if [ "$(uname -s)" = "Linux" ]; then
      systemctl --user stop azito 2>/dev/null || echo "Service not running or not installed"
    elif [ "$(uname -s)" = "Darwin" ]; then
      # The bundled CLI picks the launchd domain (gui/<uid>, or user/<uid> when nobody is logged in on the screen).
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service stop
    fi
    ;;
  status)
    require_own_service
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
    case "${1:-}" in start|stop|restart|reload|status) require_own_service ;; esac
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
