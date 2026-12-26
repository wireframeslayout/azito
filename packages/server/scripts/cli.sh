#!/bin/bash
# The `azito` commands of this version. The installed `azito` script hands everything to the version in use.
set -euo pipefail

# The logical path (hub/current), so that run.sh finds the hub's .env beside it.
CURRENT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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
  client|pair)
    COMMAND="$1"
    shift
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" "$COMMAND" "$@"
    ;;
  service)
    shift
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service "$@"
    ;;
  db|rollback)
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" "$@"
    ;;
  version)
    if [ -f "${CURRENT}/version.txt" ]; then
      head -1 "${CURRENT}/version.txt"
    else
      echo "dev"
    fi
    ;;
  *)
    echo "Usage: azito {start|stop|status|token show|token rotate|client add|client list|client revoke|pair|misao status|misao install|misao update|misao start|service status|service reload|db status|db prepare|db confirm|db choose|rollback|version}"
    ;;
esac
