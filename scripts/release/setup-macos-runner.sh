#!/bin/bash
# Prepares a Mac to build the macOS release (.github/workflows/release.yml, repository variable MACOS_RUNNER). Run once on
# the Mac as an administrator, and again to install a newer runner version:
#
#   sudo bash setup-macos-runner.sh <account that starts the runner>
#
# It creates the user `azito-builder`, which cannot log in and is in no group of the other users, and lets the given
# account run one command as it (`azito-release-runner`, below) without a password. That command runs one GitHub Actions
# job in a new folder and removes the folder. No runner is left registered or running. To undo: see the end of this file.
set -euo pipefail
# sudo may hand down a PATH without the system's own sbin.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

RUNNER_VERSION=2.339.1
RUNNER_SHA256=7858ee3f0b31047857e4d2a5ab1858ac57dc585152033cc3c806434376826962
BUILDER=azito-builder
SHARE=/usr/local/share/azito-release-runner
COMMAND=/usr/local/libexec/azito-release-runner
SUDOERS=/etc/sudoers.d/azito-release-runner

fail() { echo "error: $*" >&2; exit 1; }

[[ "$(uname -sm)" == "Darwin arm64" ]] || fail "this is for an Apple silicon Mac"
[[ "$(id -u)" == 0 ]] || fail "run it with sudo"
STARTER="${1:-}"
[[ "$STARTER" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ && "$STARTER" != "$BUILDER" ]] || fail "give the account that starts the runner"
id "$STARTER" >/dev/null 2>&1 || fail "no such account: $STARTER"
xcode-select -p >/dev/null 2>&1 || fail "install the command line tools first: xcode-select --install"

unused_id() {
  local id=560
  while dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$id" || dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$id"; do id=$((id + 1)); done
  echo "$id"
}

# ── The user ── its own primary group: a home that is open to `staff` stays closed to it.
if ! dscl . -read "/Users/$BUILDER" >/dev/null 2>&1; then
  ID="$(unused_id)"
  dscl . -create "/Groups/$BUILDER"
  dscl . -create "/Groups/$BUILDER" PrimaryGroupID "$ID"
  dscl . -create "/Users/$BUILDER"
  dscl . -create "/Users/$BUILDER" UniqueID "$ID"
  dscl . -create "/Users/$BUILDER" PrimaryGroupID "$ID"
  dscl . -create "/Users/$BUILDER" RealName "AZITO release builds"
  dscl . -create "/Users/$BUILDER" NFSHomeDirectory "/Users/$BUILDER"
  dscl . -create "/Users/$BUILDER" UserShell /usr/bin/false
  dscl . -create "/Users/$BUILDER" Password '*'
  dscl . -create "/Users/$BUILDER" IsHidden 1
fi
mkdir -p "/Users/$BUILDER"
chown "$BUILDER:$BUILDER" "/Users/$BUILDER"
chmod 700 "/Users/$BUILDER"

# ── The runner, kept as the archive ── every job unpacks its own copy.
mkdir -p "$SHARE" "$(dirname "$COMMAND")"
chown root:wheel "$SHARE"
chmod 755 "$SHARE"
ARCHIVE="actions-runner-osx-arm64-$RUNNER_VERSION.tar.gz"
curl -fsSL -o "$SHARE/runner.tar.gz.new" "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/$ARCHIVE"
echo "$RUNNER_SHA256  $SHARE/runner.tar.gz.new" | shasum -a 256 -c - >/dev/null || { rm -f "$SHARE/runner.tar.gz.new"; fail "the runner archive does not match its checksum"; }
mv "$SHARE/runner.tar.gz.new" "$SHARE/runner.tar.gz"
chown root:wheel "$SHARE/runner.tar.gz"
chmod 644 "$SHARE/runner.tar.gz"

# ── The one command ──
cat > "$COMMAND.new" <<'RUN'
#!/bin/bash
# Runs one GitHub Actions job as azito-builder and leaves nothing behind. The just-in-time configuration is the first line
# of stdin; the end of stdin (the caller is gone, or its connection is) ends the run.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/Users/azito-builder LANG=en_US.UTF-8
[[ "$(id -un)" == azito-builder ]] || { echo "error: run it as azito-builder" >&2; exit 1; }
IFS= read -r CONFIG
[[ "$CONFIG" =~ ^[A-Za-z0-9+/=]+$ ]] || { echo "error: no configuration on stdin" >&2; exit 1; }
umask 077
cd "$HOME"
WORK="$(mktemp -d "$HOME/job.XXXXXX")"
RUNNER=""
finish() {
  trap - EXIT HUP INT TERM
  [[ -z "$RUNNER" ]] || kill -TERM "$RUNNER" 2>/dev/null || true
  # Whatever the job left running is this user's and nobody else's.
  for pid in $(pgrep -u "$(id -u)"); do [[ "$pid" == "$$" ]] || kill -KILL "$pid" 2>/dev/null || true; done
  cd "$HOME" && rm -rf "$WORK"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
export TMPDIR="$WORK/tmp"
mkdir "$TMPDIR" "$WORK/runner"
tar xzf /usr/local/share/azito-release-runner/runner.tar.gz -C "$WORK/runner"
cd "$WORK/runner"
exec 4<&0
(cat <&4 >/dev/null; kill -TERM $$) &
./run.sh --jitconfig "$CONFIG" < /dev/null 4<&- &
RUNNER=$!
exec 4<&-
wait "$RUNNER"
RUN
chown root:wheel "$COMMAND.new"
chmod 755 "$COMMAND.new"
mv "$COMMAND.new" "$COMMAND"

RULE="$(mktemp)"
echo "$STARTER ALL=($BUILDER) NOPASSWD: $COMMAND \"\"" > "$RULE"
visudo -cqf "$RULE" || { rm -f "$RULE"; fail "the sudo rule is not valid"; }
install -o root -g wheel -m 440 "$RULE" "$SUDOERS"
rm -f "$RULE"

# The release runs the Intel misao once.
arch -x86_64 /usr/bin/true 2>/dev/null || softwareupdate --install-rosetta --agree-to-license

# ── What the builder can reach ──
STARTER_HOME="$(dscl . -read "/Users/$STARTER" NFSHomeDirectory | awk '{print $2}')"
if sudo -n -u "$BUILDER" /bin/ls "$STARTER_HOME" >/dev/null 2>&1; then
  echo "warning: $BUILDER can read $STARTER_HOME. Close it to others: chmod o-rx $STARTER_HOME"
else
  echo "ok: $BUILDER cannot read $STARTER_HOME"
fi
if id -Gn "$BUILDER" | tr ' ' '\n' | grep -qx admin; then fail "$BUILDER is an administrator"; fi
echo "ready: runner $RUNNER_VERSION, started by $STARTER"

# To undo:
#   sudo rm -rf /etc/sudoers.d/azito-release-runner /usr/local/libexec/azito-release-runner /usr/local/share/azito-release-runner /Users/azito-builder
#   sudo dscl . -delete /Users/azito-builder; sudo dscl . -delete /Groups/azito-builder
