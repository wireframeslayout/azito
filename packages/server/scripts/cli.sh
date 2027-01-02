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
  stop|status)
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
  *)
    echo "Usage: azito {start|stop|status|token show|token rotate|client add|client list|client revoke|pair|misao status|misao install|misao update|misao start|service status|service reload|db status|db prepare|db confirm|db choose|rollback|version}"
    ;;
esac
