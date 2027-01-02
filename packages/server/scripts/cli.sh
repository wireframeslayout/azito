#!/bin/bash
# The `azito` commands of this version. The installed `azito` script hands everything to the version in use.
# The next line tells that script that the commands here need no check of its own (the bundled CLI makes it).
# azito: asks whose service it operates
set -euo pipefail

# The logical path (hub/current), so that run.sh finds the hub's .env beside it.
CURRENT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "${1:-}" in
  start)
    # Through the service only when it is this install's (the bundled CLI says so; it also picks the launchd domain).
    if [ "$(uname -s)" = "Darwin" ] && "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service own >/dev/null 2>&1; then
      exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service start
    fi
    echo "Running the hub in the foreground (Ctrl-C stops it)."
    exec "${CURRENT}/run.sh"
    ;;
  stop|restart|status)
    # Through the bundled CLI on Linux too: it refuses to operate a service that is registered for another install
    # (and picks the launchd domain on macOS).
    exec "${CURRENT}/node" "${CURRENT}/azito-hub.cjs" service "$1"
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
  ""|help|--help)
    echo "Usage: azito {start|stop|restart|status|token show|token rotate|client add|client list|client revoke|pair|misao status|misao install|misao update|misao start|service status|service reload|db status|db prepare|db confirm|db choose|rollback|version}"
    ;;
  *)
    echo "Usage: azito {start|stop|restart|status|token show|token rotate|client add|client list|client revoke|pair|misao status|misao install|misao update|misao start|service status|service reload|db status|db prepare|db confirm|db choose|rollback|version}" >&2
    exit 1
    ;;
esac
