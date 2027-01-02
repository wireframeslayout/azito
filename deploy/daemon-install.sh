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

if ss -ltn 2>/dev/null | grep -q ':3001 '; then
  echo "WARNING: Port 3001 is already in use."
  echo "  Stop the dev server or existing daemon first."
  echo "  (systemctl --user stop azito / or kill the dev process)"
  read -rp "Continue anyway? [y/N] " ans
  [[ "$ans" =~ ^[Yy] ]] || exit 1
fi

echo "==> Building server + frontend..."
cd "$ROOT"
npm run build

UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"
sed "s|__AZITO_ROOT__|${ROOT}|g" "$ROOT/deploy/azito.service" > "$UNIT_DIR/azito.service"

loginctl enable-linger "$(whoami)" 2>/dev/null || true
systemctl --user daemon-reload
systemctl --user enable azito
systemctl --user restart azito

sleep 2
if curl -sf http://localhost:3001/ >/dev/null 2>&1; then
  echo "==> AZITO is running at http://localhost:3001/"
else
  echo "==> WARNING: Health check failed. Check logs:"
  echo "    journalctl --user -u azito -f"
fi
systemctl --user status azito --no-pager
