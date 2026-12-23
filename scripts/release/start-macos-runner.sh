#!/bin/bash
# Lends a Mac prepared by setup-macos-runner.sh to one job of the release workflow, and waits until that job is done:
#
#   scripts/release/start-macos-runner.sh <ssh destination>
#
# Start it when a release is tagged (or a trial is dispatched) while the repository variable MACOS_RUNNER is
# ["self-hosted","azito-release-macos"]. The registration is for one job; it is removed however this ends.
# Needs `gh`, logged in as an administrator of the repository.
set -euo pipefail

DESTINATION="${1:?give the ssh destination of the Mac (user@host)}"
REPO="${AZITO_RELEASE_REPO:-wireframeslayout/azito}"
WAIT_MINUTES="${AZITO_RUNNER_WAIT_MINUTES:-60}"
NAME="release-macos-$(date +%Y%m%d-%H%M%S)-$$"

RESPONSE="$(gh api -X POST "repos/$REPO/actions/runners/generate-jitconfig" -f name="$NAME" -F runner_group_id=1 \
  -f 'labels[]=self-hosted' -f 'labels[]=azito-release-macos' --jq '"\(.runner.id) \(.encoded_jit_config)"')"
RUNNER_ID="${RESPONSE%% *}"
SSH_PID=""
PIPE_DIR="$(mktemp -d)"
finish() {
  trap - EXIT
  # The Mac ends the runner when its stdin does.
  exec 3>&-
  rm -rf "$PIPE_DIR"
  [[ -z "$SSH_PID" ]] || kill "$SSH_PID" 2>/dev/null || true
  # Gone already once its job is done.
  gh api -X DELETE "repos/$REPO/actions/runners/$RUNNER_ID" >/dev/null 2>&1 || true
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

# The configuration is a credential: it goes on stdin, never as an argument. The pipe stays open for as long as this runs.
mkfifo -m 600 "$PIPE_DIR/stdin"
ssh -o BatchMode=yes -o ServerAliveInterval=30 "$DESTINATION" 'sudo -n -u azito-builder /usr/local/libexec/azito-release-runner' < "$PIPE_DIR/stdin" &
SSH_PID=$!
exec 3> "$PIPE_DIR/stdin"
printf '%s\n' "${RESPONSE#* }" >&3
echo "runner $NAME is waiting for a job on $DESTINATION"

# A runner nobody gives a job to is not left waiting.
WAITED=0
while kill -0 "$SSH_PID" 2>/dev/null; do
  sleep 10
  WAITED=$((WAITED + 10))
  if (( WAITED >= WAIT_MINUTES * 60 )) && [[ "$(gh api "repos/$REPO/actions/runners/$RUNNER_ID" --jq .busy 2>/dev/null || echo false)" != true ]]; then
    kill -0 "$SSH_PID" 2>/dev/null || break
    echo "no job came in $WAIT_MINUTES minutes" >&2
    exit 1
  fi
done
wait "$SSH_PID"
