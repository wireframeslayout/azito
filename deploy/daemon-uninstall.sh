#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The service has one name per user: only the one this checkout registered is replaced or removed.
UNIT="$HOME/.config/systemd/user/azito.service"
if [ -e "$UNIT" ] && ! grep -Fxq "ExecStart=/bin/bash ${ROOT}/deploy/run-daemon.sh" "$UNIT"; then
  echo "ERROR: ${UNIT} belongs to another install, not this checkout at ${ROOT}:" >&2
  grep '^ExecStart=' "$UNIT" >&2 || echo "  (its program cannot be read)" >&2
  echo "Nothing was changed." >&2
  exit 1
fi

systemctl --user disable --now azito 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/azito.service"
systemctl --user daemon-reload
echo "AZITO daemon uninstalled."
