#!/bin/bash
# Claude Code PreToolUse hook (matcher `AskUserQuestion`) — forward an *open* AskUserQuestion, question text and
# all, to AZITO so the chat view can render an answerable question card instead of the bare
# "waiting for an answer" banner. Sibling script to azito-interaction.sh: same destination
# profile resolution, same fire-and-forget curl, same POST /api/webhooks/agent-interaction
# with event "open" — the only difference is that this one can also fill in `content`.
#
# Why this event: PreToolUse fires before the picker opens, under every permission mode (bypassPermissions included),
# and its stdin payload carries both the complete `tool_input` (`questions: [{question, header, multiSelect, options: [{label,
# description, preview}]}]`, 1-4 questions) and `tool_use_id`, the call's ID. That ID is the question's identity: the
# transcript's `tool_use` carries it and the answer's `tool_result` repeats it, which is how the hub knows which question an
# answer belongs to and when it was answered. PermissionRequest (which this hook used before) has no `tool_use_id`, and the
# Notification hook, by contrast, only reports *that* input is being waited on, about a minute later, without any ID. A signal
# without an ID still shows the banner, but the chat cannot answer it.
#
# ── This hook MUST NOT influence the tool call ──
# A PreToolUse hook can steer Claude Code's allow/deny/input by what it prints on stdout.
# This hook is a pure observer: it writes NOTHING to stdout on any path (the curl runs in the
# background with stdout redirected to /dev/null; the JSON helper's output is captured into a
# shell variable, never echoed) and always exits 0. Every tool call that is not an AskUserQuestion
# returns immediately, before any work — no output, no delay, no side effects.
set -euo pipefail

# A headless conversation of AZITO (its runner sets this) is reported by the runner itself: nothing is sent from here.
if [[ -n "${AZITO_HEADLESS_SESSION:-}" ]]; then
  cat >/dev/null 2>&1 || true
  exit 0
fi

# Read stdin once, up front: every exit path below must consume it (a hook that leaves the
# payload unread can make the caller's write block).
STDIN_JSON="$(cat 2>/dev/null || true)"

# No jq dependency (matches azito-activity.sh / azito-interaction.sh): pull tool_name out with
# a defensive grep -o that cannot fail fatally under `set -e` when the field is missing.
TOOL_NAME="$(grep -o '"tool_name"[[:space:]]*:[[:space:]]*"[^"]*"' <<< "$STDIN_JSON" 2>/dev/null | head -1 | sed -E 's/.*:[[:space:]]*"([^"]*)"/\1/' || true)"

# Everything that is not an AskUserQuestion is none of this hook's business — see the
# "MUST NOT influence the tool call" note above.
if [[ "$TOOL_NAME" != "AskUserQuestion" ]]; then
  exit 0
fi

# When this hook fired (epoch ms of this host's clock), so the hub can tell a signal that happened before another
# from one that merely arrived after it (hooks post in the background). GNU date has %3N; BSD date prints a literal
# "3N", so perl is the fallback. With neither, the field is left out and the hub treats the signal as untimed.
HOOK_AT_MS="$(date +%s%3N 2>/dev/null || true)"
if [[ ! "$HOOK_AT_MS" =~ ^[0-9]{13,}$ ]]; then
  HOOK_AT_MS="$(perl -MTime::HiRes -e 'printf "%.0f", Time::HiRes::time() * 1000' 2>/dev/null || true)"
fi
TIME_FIELD=""
if [[ "$HOOK_AT_MS" =~ ^[0-9]{13,}$ ]]; then
  TIME_FIELD=",\"occurredAtMs\":$HOOK_AT_MS"
fi

# ── Destination profile resolution (keep in sync with azito-activity.sh) ──
# AZITO_URL / AZITO_WEBHOOK_TOKEN / AZITO_SERVER_NAME are always resolved as ONE profile,
# never merged per-variable. Overriding just the URL inline while the token still comes from
# the env file would send another hub's token to that inline endpoint — an auth failure *and*
# a credential disclosure to a hub that has no business seeing it.
#
# Resolution rules:
#   1. all three present in the environment → use that set as is (env file not read)
#   2. otherwise → drop whatever partial values are in the environment and take the whole set
#      from the env file selected by AZITO_PREFIX (mode 600, so the token never has to appear
#      in argv)
#
# Rule 2 drops partial values rather than filling the gaps from the file, and it is the common
# path: the hub injects AZITO_URL into every tmux session/window it creates, so "URL only, no
# token" is the normal ambient state. Treating that as a partial profile is exactly the unsafe
# merge. Switching destinations is therefore done with AZITO_PREFIX
# (`~/.azito/azitoctl-<prefix>.env`), never by overriding individual variables.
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

AZITO_URL="${AZITO_URL:-http://localhost:3001}"
AZITO_WEBHOOK_TOKEN="${AZITO_WEBHOOK_TOKEN:-}"
AZITO_SERVER_NAME="${AZITO_SERVER_NAME:-}"

if [[ -z "$AZITO_WEBHOOK_TOKEN" || -z "$AZITO_SERVER_NAME" ]]; then
  exit 0
fi

# A pane run by the misao daemon has no $TMUX_PANE; the daemon exports its own pane id as
# $MISAO_PANE_ID, and the hub resolves the window from that id (webhook field `misaoPaneId`).
# Only when $TMUX_PANE is absent, so a tmux pane takes exactly the path below as before.
if [[ -z "${TMUX_PANE:-}" && "${MISAO_PANE_ID:-}" =~ ^p_[0-9A-Z]{26}$ ]]; then
  if [[ "$AZITO_SERVER_NAME" == *'"'* || "$AZITO_SERVER_NAME" == *'\'* ]]; then
    exit 0
  fi
  PAYLOAD=$(printf '{"serverName":"%s","misaoPaneId":"%s","event":"open"%s}' \
    "$AZITO_SERVER_NAME" "$MISAO_PANE_ID" "$TIME_FIELD")
else
  if [[ -z "${TMUX_PANE:-}" ]] || ! command -v tmux >/dev/null 2>&1; then
    exit 0
  fi

  # AZITO creates a per-tab tmux *linked session* (`tmux new-session -t <src> -s
  # _azito_<src>_<ts>`, sharing the same window group). For a pane reached via a linked session,
  # #{session_name} resolves to that throwaway `_azito_*` name, not the canonical session the
  # `windows` table keys on — so the lookup would silently miss and the signal gets dropped.
  # #{session_group} resolves to the *original* session name in both linked and unlinked cases,
  # so prefer it whenever the pane's session is grouped.
  IDENT="$(tmux display-message -p -t "$TMUX_PANE" '#{?session_grouped,#{session_group},#{session_name}}|#{window_index}|#{window_name}|#{pane_index}' 2>/dev/null)" || exit 0
  [[ -n "$IDENT" ]] || exit 0

  IFS='|' read -r SESSION_NAME WINDOW_INDEX WINDOW_NAME PANE_INDEX <<< "$IDENT"

  # A window name containing `|` would shift the IFS split above and corrupt the numeric fields —
  # verify both indices are pure digits before sending.
  if [[ ! "$WINDOW_INDEX" =~ ^[0-9]+$ || ! "$PANE_INDEX" =~ ^[0-9]+$ ]]; then
    exit 0
  fi

  # NOTE (v1): session/window names containing JSON-special characters (`"`, `\`) are a
  # theoretical gap — AZITO-generated tmux names never contain them, so this is intentionally out
  # of scope for now. As a minimal safety guard, skip sending rather than emit malformed JSON.
  for value in "$AZITO_SERVER_NAME" "$SESSION_NAME" "$WINDOW_NAME"; do
    if [[ "$value" == *'"'* || "$value" == *'\'* ]]; then
      exit 0
    fi
  done

  PAYLOAD=$(printf '{"serverName":"%s","sessionName":"%s","windowIndex":%s,"windowName":"%s","paneIndex":%s,"event":"open","muxPaneRef":"%s"%s}' \
    "$AZITO_SERVER_NAME" "$SESSION_NAME" "$WINDOW_INDEX" "$WINDOW_NAME" "$PANE_INDEX" "${TMUX_PANE:-}" "$TIME_FIELD")
fi

# ── content ──
# 質問文・選択肢は自由文字列（改行・引用符・非 ASCII を含みうる）なので、bash の文字列操作で
# JSON を組み立てるのは安全に行えない。ここだけは node に委ね、node が出力する 1 つの JSON
# フィールド（"content":{...} か、送れない理由を示す "contentDropped":"..."。あれば質問の ID "toolUseId" も）を payload へ足す。
# 内容を黙って捨てることはしない: node が無い（no_node）、tool_input が AskUserQuestion の形でない
# （invalid_shape）、大きすぎる（too_large）は、いずれも理由つきで送り、ハブが記録してバナーに
# 理由を出す。1〜4 問・複数選択・多数の選択肢はそのまま送る（形の検証と上限はハブ側 = 境界）。
# 標準入力経由で渡すのは、質問文が argv に載って `ps` から読めるのを避けるため。
CONTENT_FIELD='"contentDropped":"no_node"'
if command -v node >/dev/null 2>&1; then
  CONTENT_FIELD="$(printf '%s' "$STDIN_JSON" | node -e '
    let raw = "";
    process.stdin.on("data", (c) => { raw += c; });
    process.stdin.on("end", () => {
      let id = {};
      const emit = (fields) => process.stdout.write(JSON.stringify({ ...fields, ...id }).slice(1, -1));
      const dropped = (reason) => emit({ contentDropped: reason });
      try {
        const payload = JSON.parse(raw);
        if (typeof payload.tool_use_id === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(payload.tool_use_id)) id = { toolUseId: payload.tool_use_id };
        const questions = payload && payload.tool_input && payload.tool_input.questions;
        if (!Array.isArray(questions) || questions.length === 0) return dropped("invalid_shape");
        const normalized = questions.map((q) => ({
          question: String((q && q.question) || ""),
          header: q && q.header != null ? String(q.header) : undefined,
          multiSelect: !!(q && q.multiSelect),
          options: (q && Array.isArray(q.options) ? q.options : []).map((o) => ({
            label: String((o && o.label) || ""),
            description: o && o.description != null ? String(o.description) : undefined,
            hasPreview: !!(o && o.preview != null && o.preview !== ""),
          })),
        }));
        emit({ content: { toolName: String(payload.tool_name), questions: normalized } });
      } catch {
        dropped("invalid_shape");
      }
    });
  ' 2>/dev/null || true)"
  [[ -n "$CONTENT_FIELD" ]] || CONTENT_FIELD='"contentDropped":"invalid_shape"'
fi

# 大きさの上限ガード: 巨大な質問で余計な転送コストに当たるくらいなら、content を落として理由
# （too_large）を送る方が確実に届く。ハブ側にも別に上限がある（interactionContent.ts）。
# PAYLOAD の末尾の `}` を外してフィールドを足す（misao / tmux のどちらの形でも同じ）。
PAYLOAD_HEAD="${PAYLOAD%\}}"
CANDIDATE="${PAYLOAD_HEAD},${CONTENT_FIELD}}"
if [[ ${#CANDIDATE} -gt 262144 ]]; then
  # The question's ID is the last field node wrote; keep it, since an answer is tied to it.
  ID_FIELD="$(grep -oE ',"toolUseId":"[A-Za-z0-9_.:-]{1,200}"$' <<< "$CONTENT_FIELD" 2>/dev/null | head -1 || true)"
  CANDIDATE="${PAYLOAD_HEAD},\"contentDropped\":\"too_large\"${ID_FIELD}}"
fi
PAYLOAD="$CANDIDATE"

# Fire-and-forget in the background so this never blocks Claude's turn.
#
# Neither the token nor the question text may appear in curl's argv (`ps` exposes it to every
# local user), and the payload here is not a fixed shape like the sibling hooks' — it carries
# whatever the agent asked about, which can be as sensitive as the conversation itself. Both
# therefore reach curl out of band, and since only one of them can use stdin:
#   - payload → stdin, via `--data-binary @-` (a pipe, so no size limit and no shell quoting)
#   - token   → `--config <(...)`, i.e. a process substitution curl reads as a file. The
#               substitution runs bash's *builtin* printf in a subshell, so the token is never
#               a separate process's argument either, and no file is left behind on disk
#               (contrast a temp file, which would need mode 600 and cleanup on every exit path).
# This keeps the same "token never in argv" guarantee as azito-activity.sh's `--config -`.
( printf '%s' "$PAYLOAD" | curl -sf \
    --config <(printf 'header = "Authorization: Bearer %s"\n' "$AZITO_WEBHOOK_TOKEN") \
    -X POST "${AZITO_URL}/api/webhooks/agent-interaction" \
    -H "Content-Type: application/json" \
    --data-binary @- \
    --max-time 3 \
    >/dev/null 2>&1 || true
) &

exit 0
