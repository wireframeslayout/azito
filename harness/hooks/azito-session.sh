#!/bin/bash
# Claude Code SessionStart hook — tell AZITO the session ID the agent is now running
# under, so the hub can keep windows.agent_session_id current when the session changes
# mid-conversation (/resume, /subtask, ...). Sends `event: "session"` to the
# agent-activity webhook, which never changes the window's activity state.
set -euo pipefail

# A headless conversation of AZITO (its runner sets this) is reported by the runner itself: nothing is sent from here.
if [[ -n "${AZITO_HEADLESS_SESSION:-}" ]]; then
  cat >/dev/null 2>&1 || true
  exit 0
fi

# ── Destination profile resolution ──
# Same single-profile rule as azito-activity.sh (see "Destination profile resolution"
# there): URL / token / server name are never merged per-variable.
if [[ -n "${AZITO_URL:-}" && -n "${AZITO_WEBHOOK_TOKEN:-}" && -n "${AZITO_SERVER_NAME:-}" ]]; then
  : # complete profile supplied by the caller — use it untouched
else
  AZITO_URL=""
  AZITO_WEBHOOK_TOKEN=""
  AZITO_SERVER_NAME=""
  AZITOCTL_ENV="$HOME/.azito/azitoctl${AZITO_PREFIX:+-$AZITO_PREFIX}.env"
  if [[ -f "$AZITOCTL_ENV" ]]; then
    set +u
    . "$AZITOCTL_ENV"
    set -u
  fi
fi

EVENT="session"

STDIN_JSON="$(cat 2>/dev/null || true)"
SESSION_ID="$(grep -o '"session_id"[[:space:]]*:[[:space:]]*"[^"]*"' <<< "$STDIN_JSON" 2>/dev/null | head -1 | sed -E 's/.*:[[:space:]]*"([^"]*)"/\1/' || true)"
if [[ ! "$SESSION_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  exit 0
fi
SESSION_FIELD="$(printf ',"sessionId":"%s"' "$SESSION_ID")"

# Encode the directory as JSON without placing it in executable shell text.
json_string() {
  local input="$1" char code i
  printf '"'
  for ((i=0; i<${#input}; i++)); do
    char="${input:i:1}"
    case "$char" in
      '"') printf '\\"' ;;
      '\') printf '\\\\' ;;
      $'\n') printf '\\n' ;;
      $'\r') printf '\\r' ;;
      $'\t') printf '\\t' ;;
      $'\b') printf '\\b' ;;
      $'\f') printf '\\f' ;;
      *) printf -v code '%d' "'$char"; if ((code < 32)); then printf '\\u%04x' "$code"; else printf '%s' "$char"; fi ;;
    esac
  done
  printf '"'
}
CONFIG_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
case "$CONFIG_DIR" in
  '~') CONFIG_DIR="$HOME" ;;
  '~/'*) CONFIG_DIR="$HOME/${CONFIG_DIR:2}" ;;
  /*) ;;
  *) CONFIG_DIR="$PWD/$CONFIG_DIR" ;;
esac
CONFIG_FIELD=",\"claudeConfigDir\":$(json_string "$CONFIG_DIR")"
if [[ -n "${CLAUDE_CONFIG_DIR:-}" ]]; then CONFIG_FIELD+=',"claudeConfigDirExplicit":true'; else CONFIG_FIELD+=',"claudeConfigDirExplicit":false'; fi
SESSION_FIELD+="$CONFIG_FIELD"
# A claude started by another one (`claude -p` from its Bash tool) is not the conversation of the pane: above the one
# that runs this hook there is another, with some other program (a shell) in between. A wrapper that starts the program
# itself as its child is one Claude Code. What is claude is told as azito-hook.mjs and the hub tell it. The processes are
# listed once: this runs while Claude Code starts. The first claude above is the one that ran the hook: its pid tells the
# hub which process is speaking.
ABOVE="$(COLUMNS= ps -A -o pid=,ppid=,command= 2>/dev/null | awk -v from="$PPID" '
  function claude(line,   words, n, i) {
    n = split(line, words)
    if (n == 0) return 0
    if (words[1] ~ /(^|\/)claude(\.exe)?$|\/claude\/versions\/[^\/]+$/) return 1
    if (words[1] !~ /(^|\/)(node|bun)(\.exe)?$/) return 0
    for (i = 2; i <= n; i++) {
      if (words[i] !~ /^-/) return words[i] ~ /@anthropic-ai\/claude-code\/[^\/]+\.[cm]?js$|(^|\/)claude(\.[cm]?js)?$/
      if (words[i] ~ /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions)$/) i++
      else if (words[i] !~ /^(--(max-old-space-size|max-semi-space-size|stack-size)=[0-9]+|--(enable-source-maps|no-warnings|no-deprecation|trace-warnings|trace-deprecation|expose-gc|preserve-symlinks|preserve-symlinks-main))$/) return 0
    }
    return 0
  }
  { pid = $1; parent[pid] = $2; $1 = ""; $2 = ""; command[pid] = $0 }
  END {
    for (pid = from; (pid in parent) && !seen[pid]++; pid = parent[pid]) {
      if (!claude(command[pid])) between = below
      else if (between) { nested = 1; break }
      else { below = 1; if (!first) first = pid }
    }
    print first + 0, nested + 0
  }' || true)"
read -r CLAUDE_PID NESTED <<< "$ABOVE" || true
if [[ "${CLAUDE_PID:-}" =~ ^[1-9][0-9]*$ ]]; then SESSION_FIELD+=",\"claudePid\":$CLAUDE_PID"; fi
if [[ "${NESTED:-}" == 1 ]]; then SESSION_FIELD+=',"claudeNested":true'; fi
# GNU date provides nanoseconds; BSD date emits a literal N and falls back to seconds.
HOOK_TIME="$(date +%s%N)"
if [[ ! "$HOOK_TIME" =~ ^[0-9]+$ ]]; then
  HOOK_TIME="$(perl -MTime::HiRes -e 'printf "%.0f000", Time::HiRes::time() * 1000000' 2>/dev/null || date +%s000000000)"
fi
SESSION_FIELD+=",\"hookTimestamp\":\"$HOOK_TIME\""
# The same moment in ms, as every hook sends it (see azito-activity.sh); a nanosecond clock reading is 19 digits.
if [[ "$HOOK_TIME" =~ ^[0-9]{19}$ ]]; then
  SESSION_FIELD+=",\"occurredAtMs\":${HOOK_TIME:0:13}"
fi


AZITO_URL="${AZITO_URL:-http://localhost:3001}"
AZITO_WEBHOOK_TOKEN="${AZITO_WEBHOOK_TOKEN:-}"
AZITO_SERVER_NAME="${AZITO_SERVER_NAME:-}"

if [[ -z "$AZITO_WEBHOOK_TOKEN" || -z "$AZITO_SERVER_NAME" ]]; then
  exit 0
fi

# A pane run by the misao daemon has no $TMUX_PANE; the hub resolves the window from
# $MISAO_PANE_ID (webhook field `misaoPaneId`). A tmux pane takes the other path.
if [[ -z "${TMUX_PANE:-}" && "${MISAO_PANE_ID:-}" =~ ^p_[0-9A-Z]{26}$ ]]; then
  if [[ "$AZITO_SERVER_NAME" == *'"'* || "$AZITO_SERVER_NAME" == *'\'* ]]; then
    exit 0
  fi
  PAYLOAD=$(printf '{"serverName":"%s","misaoPaneId":"%s","event":"%s"%s}' \
    "$AZITO_SERVER_NAME" "$MISAO_PANE_ID" "$EVENT" "$SESSION_FIELD")
else
  if [[ -z "${TMUX_PANE:-}" ]] || ! command -v tmux >/dev/null 2>&1; then
    exit 0
  fi

  # #{session_group} resolves to the original session name for AZITO's per-tab linked
  # sessions (see azito-activity.sh for the full rationale; keep the expression in sync).
  IDENT="$(tmux display-message -p -t "$TMUX_PANE" '#{?session_grouped,#{session_group},#{session_name}}|#{window_index}|#{window_name}|#{pane_index}' 2>/dev/null)" || exit 0
  [[ -n "$IDENT" ]] || exit 0

  IFS='|' read -r SESSION_NAME WINDOW_INDEX WINDOW_NAME PANE_INDEX <<< "$IDENT"

  # A window name containing `|` would shift the split above — verify both indices.
  if [[ ! "$WINDOW_INDEX" =~ ^[0-9]+$ || ! "$PANE_INDEX" =~ ^[0-9]+$ ]]; then
    exit 0
  fi

  # Skip rather than emit malformed JSON for names with JSON-special characters.
  for value in "$AZITO_SERVER_NAME" "$SESSION_NAME" "$WINDOW_NAME"; do
    if [[ "$value" == *'"'* || "$value" == *'\'* ]]; then
      exit 0
    fi
  done

  PAYLOAD=$(printf '{"serverName":"%s","sessionName":"%s","windowIndex":%s,"windowName":"%s","paneIndex":%s,"event":"%s","muxPaneRef":"%s"%s}' \
    "$AZITO_SERVER_NAME" "$SESSION_NAME" "$WINDOW_INDEX" "$WINDOW_NAME" "$PANE_INDEX" "$EVENT" "${TMUX_PANE:-}" "$SESSION_FIELD")
fi

# Fire-and-forget in the background so this never blocks Claude Code. The token is fed
# via `--config -` (stdin) so it never appears in argv.
( curl -sf --config - -X POST "${AZITO_URL}/api/webhooks/agent-activity" \
    -H "Content-Type: application/json" \
    -d "$PAYLOAD" \
    --max-time 3 \
    >/dev/null 2>&1 <<CURLCFG || true
header = "Authorization: Bearer ${AZITO_WEBHOOK_TOKEN}"
CURLCFG
) &

exit 0
