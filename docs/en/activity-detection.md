# Activity Detection Tier Reference

The complete specification of how AZITO decides whether an agent window is running, blocked,
or idle. It covers the five observation sources and their priority order, stop reasons,
timing constants, how to read the diagnostics panel, the AskUserQuestion interaction
lifecycle, and what is supported per server type.

The core of the judgment is `packages/server/src/modules/operations/AgentActivityMonitor.ts`.
Every constant name below matches the implementation.

## 1. Overview -- the priority ladder

`AgentActivityMonitor` evaluates every window (key = `serverName::target`, pane suffix
normalized) **every 5 seconds**. Each key is asked top-down and **settles at the first tier
that reaches a verdict**, so a lower tier's `working` can never structurally overwrite a
higher tier's `idle`.

```
Tier 0  tui-supervisor (event-driven, highest priority)
        A PTY wrapper around the agent reports active / idle / exit directly over
        WebSocket. Latency ~1s. Lower tiers are bypassed entirely for a connected key
   |  if not connected / no frame received yet
   v
Tier 1  Claude Code hooks (event-driven)
        UserPromptSubmit sends "start", Stop sends "stop" via webhook. Latency: immediate.
        On a crash the state lapses when the foreground reverts to a bare shell
   |  if no signal
   v
Tier 2  Pane classification (polling, title/screen rules)
        Classified from the pane title glyph (◐◑◒◓ = working / ✳ = idle) and the screen
        tail ("esc to interrupt" = working, a permission prompt = blocked). Latency ~5s
   |  if unclassifiable (unknown)
   v
Tier 3  Activity heuristic (polling)
        tmux window_activity advanced within 30s AND the foreground command is not a bare
        shell. Start is debounced
   |  if still undecided
   v
Tier 4  Process liveness + session transcript (background probe)
        Finds claude/codex in the pane's process tree and classifies the tail of the
        session JSONL. The catch-all for hand-launched panes with neither a supervisor
        nor hooks. Additive, working-only verdict
```

### Three special cases

| Case | Behavior |
|---|---|
| Execution runs (task execution) | A run registered as in-flight counts as running with no detection at all (registered = running). If a supervisor is attached, its active/idle refines that |
| Supervisor-only entries | Even with no row in the `windows` table, a connected supervisor is itself grounds for appearing in the activity snapshot (e.g. a hand-launched `azs claude` pane) |
| Blocked refinement | Only for keys where Tier 0 reported `idle` (and keys whose idle title Tier 2 classified), the screen rules additionally check for a waiting-for-answer prompt (an AskUserQuestion picker, etc.); if matched, the state is refined to **blocked**. While blocked, no `completed` transition is emitted -- completion is only announced once the prompt clears. **It never promotes to `working`** (the ladder invariant holds) |

Blocked refinement exists because the supervisor can only see the title. Claude Code keeps
the idle glyph (`✳ `) in the title while an AskUserQuestion picker is open, so a
title-only observer reports idle.

## 2. Tier 0 -- supervisor (the real-time primary)

`tui-supervisor` launches the agent wrapped in a PTY and holds a persistent WebSocket to the
hub (`/ws/supervisor`) with a 10s heartbeat and unbounded exponential-backoff reconnection.

### Three-tier detector inside the supervisor (S1 → S2 → S3)

The supervisor classifies agent state through a three-tier priority ladder: screen rules, title,
and byte volume. Once a higher tier returns a non-`unknown` result, the lower tiers are skipped.

| Tier | Detector | Behavior |
|------|----------|----------|
| S1 screen | Screen rules | PTY output is fed into `@xterm/headless`; the prompt box (two `─` rule lines with `❯`) and the block above it are evaluated by `classifyScreen()`. Rules match in priority order: blocked > working > idle. `skip` (transcript viewer etc.) preserves the previous state |
| S2 title | Title tracking | Parses OSC 0/2 titles in the PTY output. Switches to title-authoritative mode **only after observing a recognized marker** (working `⠀-⣿ ◐◑◒◓ ✻✶✽✢∗` / idle `✳ ` / `Action Required`). Under tmux, Claude Code ≥2.1.236 fixes the title to `✳`, so S1 takes precedence |
| S3 bytes | Byte-volume tracking | Decides active/idle from output volume in a 3s window. Active only when S1 and S2 both return `unknown` (a generic TUI whose titles and screen are not recognized) |

Screen rules (`classifyScreen` / `classifyTitle` / `splitPromptBox`) are centralized in
`@azito/shared` (`packages/shared/src/agentScreenRules.ts`) and shared with server-side Tier 2.

Activity frames carry `decidedBy: 'screen' | 'title' | 'bytes'`, shown in the activity
diagnostics panel.

Sending: an activity frame is sent **on transition**, plus a 15s keepalive resend while active.
Child process exit is sent explicitly as `child_exit`.

### How the hub treats it

The state a connected supervisor reports is **authoritative for that key**; Tiers 1-4 are not
consulted. The state only disappears on `child_exit` or WS disconnect (never through
inference). Measured latency for a start is **about 1 second**.

For diagnostics, a Tier 0 verdict carries the time its signal was received (`evidenceAt`).
While a supervisor has reconnected but not yet sent a frame, the old connection's verdict is
not displayed as "Tier 0 alive" -- it degrades to undecided / awaiting frame.

### Re-exporting TMUX / TMUX_PANE to the child process

`PtyProxy` launches the child command through `$SHELL -lc` -- the login shell is required so
PATH resolves (nvm/nodenv/Homebrew). But login profile processing frequently drops `TMUX` and
`TMUX_PANE`, and every Claude Code hook (`azito-activity`, `azito-interaction`,
`azito-notify`, `azito-question`) exits early when `TMUX_PANE` is empty. The result was that
Tier 1 signals, the pending-answer banner, and completion notifications were silent in every
supervised window.

`buildLoginShellCommand()` (`packages/tui-supervisor/src/PtyProxy.ts`) now re-exports both
variables at the head of the command string, but only when they have a value. Because that
runs after profile evaluation, they are reliably restored. Nothing is injected when launched
outside tmux.

### Supervisor credential resolution (AZITO_PREFIX support)

The supervisor resolves `AZITO_URL` / `AZITO_WEBHOOK_TOKEN` via `resolveHubEnv()`
(`packages/tui-supervisor/src/env.ts`). Resolution order: process environment variables first,
then the env file.

When the hub runs in `--prefix` mode (`AZITO_HARNESS_PREFIX` is set), it embeds
`AZITO_PREFIX=<prefix>` as an env variable on the supervisor's launch command
(`SupervisorLaunch.wrapWithSupervisor()`). The supervisor reads `AZITO_PREFIX` and resolves
`~/.azito/azitoctl-<prefix>.env` to obtain the hub's `AZITO_WEBHOOK_TOKEN`. When no prefix is
set, it reads `~/.azito/azitoctl.env` as before.

This follows the same `AZITO_PREFIX` convention as Tier 1's "Atomic destination-profile
resolution" (§3 below). The env file written by `harness/setup.sh --prefix <name>` is selected
by both hooks and the supervisor using the same convention.

### S3: Byte-volume heuristic (combined mode)

Active only when S1 and S2 both return `unknown`. With Claude Code ≥2.1.236 on tmux, S1
(screen rules) decides first, so S3 is normally not reached. It remains as a fallback for
pre-S1 supervisors or generic TUIs whose titles and screen yield no classification.

- The byte-volume heuristic determines idle/active
- Echo filtering: the threshold must be exceeded **with fresh output in that tick** for
  `ACTIVE_CONSECUTIVE_TICKS` (2) consecutive ticks before transitioning idle→active (a single
  keystroke echo burst does not trigger a transition)
- Observing a `working` / `blocked` title instantly promotes the tracker to S2
  (title-authoritative mode)
- S3 frames carry `decidedBy: 'bytes'` and no `status`

### S1 working → idle hold

When S1 (screen rules) detects a working → idle transition, the tracker requires
`IDLE_CONFIRMATIONS` (3) consecutive confirmations at `IDLE_RECHECK_MS` (100ms) intervals,
capped at `IDLE_HOLD_CAP_MS` (700ms). This prevents false idle signals during the transient
frames when Claude Code's spinner line is cleared before the prompt box appears.
idle → working / blocked transitions are immediate.

| Constant | Value | Description |
|----------|-------|-------------|
| `ACTIVE_CONSECUTIVE_TICKS` | 2 | S3: consecutive above-threshold ticks needed for idle→active |
| `DEBOUNCE_MS` | 120 | S1: per-chunk screen evaluation debounce |
| `MAX_DEBOUNCE_MS` | 300 | S1: max debounce from first pending chunk |
| `IDLE_RECHECK_MS` | 100 | S1: working→idle confirmation interval |
| `IDLE_CONFIRMATIONS` | 3 | S1: working→idle confirmation count |
| `IDLE_HOLD_CAP_MS` | 700 | S1: working→idle confirmation time cap |

| Constant | Value | Description |
|----------|-------|-------------|
| `ACTIVE_CONSECUTIVE_TICKS` | 2 | Consecutive above-threshold ticks needed for idle→active (only ticks with fresh output count) |

### Registration snapshot frame

On receiving a `registered` message, `HubClient` sends the `ActivityTracker`'s current state
as a single activity frame (at the same point as the `ready` re-send). This ensures the hub
receives a known baseline even when activity transitions that occurred before registration
were dropped. This also fires on reconnect.

## 3. Tier 1 -- Claude Code hooks

| Element | Behavior |
|---|---|
| Signal | `UserPromptSubmit` hook → `start`, `Stop` hook → `stop`, posted to `POST /api/webhooks/agent-activity` (shared `AZITO_WEBHOOK_TOKEN`) |
| Key resolution | tmux `#{?session_grouped,#{session_group},#{session_name}}` -- so even a browser-tab linked session (`_azito_*`) matches the `windows` table under the canonical session name. Applied to **every matching window row** |
| Effect | Flips that key's state immediately, bypassing Tiers 2/3 |
| Lapse | Crash failsafe: cleared when the foreground pane reverts to a bare shell without a Stop signal. Also cleared when the window disappears |
| Prerequisite | Each server must be wired with `harness/setup.sh`. In an unwired environment the hooks never fire and the lower tiers take over |

### Atomic destination-profile resolution (the AZITO_PREFIX convention)

`AZITO_URL`, `AZITO_WEBHOOK_TOKEN` and `AZITO_SERVER_NAME` are **always resolved as one
profile**, never merged per variable.

| Rule | Condition | Action |
|---|---|---|
| 1 | All three present in the environment | Use that set untouched (the env file is not read) |
| 2 | Otherwise | Discard every partial value in the environment and take the whole set from the env file selected by `AZITO_PREFIX` (`~/.azito/azitoctl[-<prefix>].env`, mode 600) |

Rule 2 drops partial values rather than gap-filling them because the hub injects `AZITO_URL`
into every tmux session/window it creates, so "URL present, token absent" is the normal
ambient state. Adopting that partial profile would send **another hub's token** from the env
file to the injected URL -- an auth failure and a credential disclosure at once.

Switching destinations is therefore done with **`AZITO_PREFIX` alone**, never by overriding
individual variables. `harness/setup.sh --prefix <name> ...` writes that env file and embeds
only `AZITO_PREFIX` into the hook command in settings.json. The token reaches curl via
`--config -` (stdin) and never appears in argv.

After resolution, an empty `AZITO_WEBHOOK_TOKEN` or `AZITO_SERVER_NAME` makes the hook exit 0
without doing anything.

Scripts involved: `harness/hooks/azito-activity.sh`, `azito-interaction.sh`,
`azito-question.sh`, `azito-session.sh`, `azito-subagent.sh`.

### Following the session id (SessionStart hook / `sessionId`)

When Claude Code's session id changes mid-conversation (`/resume`, `/subtask`, ...),
`windows.agent_session_id` stays at the value from window creation and a respawn's `--resume`
reopens the old session. To prevent that, the hooks read `session_id` from the stdin JSON and
add `sessionId` to the webhook body only when it is a UUID (`start`/`stop` from
`azito-activity.sh` do the same). The `SessionStart` hook (`azito-session.sh`, registered by
`setup.sh`) posts it as `event: "session"`.

- The hub updates `agent_session_id` of the matched **agent window** (`window_type = 'agent'`) only when it differs from `sessionId`
- `event: "session"` never changes the activity (Tier 1 hook) state
- Each update shows up as `sessionUpdate` (`from` / `to` / `at` / `event`) in `GET /api/debug/activity`

SessionStart also sends `claudeConfigDir`, `claudeConfigDirExplicit`, and `hookTimestamp` to record local configuration per pane, including split panes (ordinal ≥ 2). Start / stop do not update IDs for windows with a recorded directory, and sleeping windows are not updated. Invalid configuration metadata is discarded while session ID tracking continues. See [isolated execution](isolated-execution.md).

### Window identification (phase 4: muxPaneRef-first)

When matching Tier 0 (supervisor) and Tier 1 (hook) signals to `windows` table rows on the hub, the following priority applies:

| Priority | Method | Details |
|---|---|---|
| 1 | `muxPaneRef` (tmux `%N`) | `PaneHandleResolver` reverse-looks up the pane ID via `IMuxClient.refFromPaneHandle()` → `windowRepo.findByServerAndRef()`. Results are cached for 30s (positive) / 5s (negative) and invalidated on `sessions:updated` |
| 2 | 4-element matching (fallback) | Walks `windows.findAll()` matching session name + windowSpec (name or index) + paneIndex. Used when `muxPaneRef` is absent or the reverse lookup fails |

When a supervisor's `register` is accepted with a `muxPaneRef`, the hub immediately fires a background reverse-lookup to warm the cache (`PaneHandleResolver.warm()`). This ensures supervisor rows in the diagnostics panel are matched by `muxPaneRef` even before any hook signal arrives.

The diagnostics panel (`GET /api/debug/activity`) includes `supervisorMatchedBy` (how the supervisor was matched) and `hook.matchedBy` (how the hook signal was matched) on each row.

## 4. Tier 2 -- pane classification (title/screen)

Every 5s poll classifies the pane title and screen tail with rules (`paneStateClassifier.ts`).
The rule lists are first-match-wins and use **the same glyph set** as the supervisor's title
tracking (by convention, changing one means updating `WORKING_SPINNER_RE` in
`packages/tui-supervisor/src/TitleStateTracker.ts` too).

| Agent | Rules (first match wins) |
|---|---|
| claude | Screen shows a select/confirm prompt ("enter to select" + "esc to cancel", "do you want to proceed?") → **blocked** / title starts with a working glyph → working / `✳ ` → idle / screen contains "esc to interrupt" → working / prompt box (`❯`) → idle |
| codex | Title contains "Action Required" → **blocked** / working glyph → working / screen shows a confirmation ("allow command?", "enter to submit", "[y/n]", etc.) → blocked / a non-empty title alone → idle |

Anything other than `claude` / `codex` (e.g. `generic`) always returns `unknown` and falls
through to Tier 3 (`CLASSIFIABLE_AGENT_TYPES`).

### The `api_error` rule (error state)

The claude screen rules include `api_error`. It detects Claude Code's API error display (an
`API Error` line followed by `Request timed out`, `Overloaded`, `Connection error` or
`Service unavailable`) in the area above the prompt box (the `above` region) and classifies the
pane as the `error` state.

- It is distinct from a normal `idle` (successful completion); the stop transition carries the
  `api_error` reason (§7)
- Its priority is 80, lower than `permission_prompt` (85), so a select/confirm prompt on screen
  still wins as blocked

### The screen check is tri-state (blocked / not_blocked / unknown)

The answer of a screen check (`screenVerdict()`) has three values. `unknown` is **not** a
synonym for "not blocked" -- it means **"could not look"**.

| Answer | Condition |
|---|---|
| `blocked` | A screen rule matched blocked |
| `not_blocked` | The screen was read and was not blocked |
| `unknown` | `capture-pane` failed or exited non-zero, the tmux snapshot (`listSessions`) failed for that server, or the agent type has no classification rules |

On `unknown`, the key **keeps the status it published on the previous tick**
(`heldStatusOnUnknown()`). This is a **deferral, not a promotion** -- it retains the status it
already had (working or blocked) and never a better one -- and it is bounded: once the
failures have lasted **`UNKNOWN_HOLD_MS` (30s)**, the tier's own verdict stands again.
`unknownSince` records the **first** failure of a run and is not reset by later ones (any
success clears it).

### Suppressing re-captures, and concurrency

`capture-pane` is an expensive round trip, so these cache rules bound how often it runs:

- A repeat question within the same tick returns the cached value
- If the previous answer was `not_blocked` and `window_activity` has not advanced since that
  successful check, no re-capture happens (a pane that is not redrawing is not read again)
- A cached `blocked` is **never** reused -- noticing the moment the prompt clears is the whole
  point, and a pane that only redraws its input box cannot invalidate the cache through
  activity alone
- `unknown` is not reused either (re-read every tick)

Captures are prefetched in bulk before the ladder runs (`prefetchScreenVerdicts()`), with at
most **`SCREEN_CHECK_CONCURRENCY` (4) in flight per server**. Run one after another, a tick
would cost the sum of every pane's round trip and exceed the tick interval, causing the next
tick to be dropped. Servers run in parallel with each other.

## 5. Tier 3 -- the activity heuristic

| Condition | Behavior |
|---|---|
| Running | tmux `window_activity` advanced within **30 seconds** (`ACTIVITY_THRESHOLD_SEC`) AND the foreground pane's command is not a bare shell (excluded because keystroke echo in a shell also advances activity) |
| Start debounce | An unconfirmed key needs `START_CONFIRM_ADVANCES` (2) activity advances inside a trailing `START_WINDOW_TICKS` (4 ticks ≈ 20s) window before it is confirmed -- a single burst of output does not light it up (focusing a pane bumps `window_activity` exactly once) |
| Stop | Activity has not advanced for 30 seconds, or the foreground reverts to a bare shell |

The debounce counts advances in a sliding window rather than requiring N consecutive ticks so
that a burst-style agent, which only writes output every ~15s, is not missed.

## 6. Tier 4 -- process + transcript (the probe)

The catch-all for windows with no supervisor, no hooks, and where neither the title nor the
activity volume says anything. The snapshot is refreshed **in the background every 15
seconds**, and `collect()` only reads the cache (it never blocks a tick).

| Stage | Behavior |
|---|---|
| 1. Process liveness | Looks for claude/codex (by basename) among the pane's descendant processes, using a `list-panes`/`ps` snapshot taken once per server. If absent → offline |
| 2. Session resolution | The window's `agentSessionId` (when unlinked, the resolver's cwd matching is kicked off automatically at low frequency with backoff, and written back under an adoption guard) |
| 3. Tail scan | Scans the tail of the session JSONL with an escalating backward scan and classifies it as `in_progress` / `terminal_final` / `terminal_interrupted` / `terminal_local` / `unknown` (see below) |
| 4. Verdict | **It reports working only when** the tail is `in_progress` AND the timestamp of the last meaningful entry is within **120 seconds** (`SESSION_ACTIVITY_WINDOW_MS`). `terminal_*` and unknown are never grounds for working (file mtime is deliberately not used, so a housekeeping write on resume cannot light it up) |
| 5. Completion synthesis | On observing `terminal_final`, the probe carries a `completedAt`, and the server **synthesizes a `completed` transition** even for a turn so short that no tick ever saw it running (30s acceptance window, with double-emission protection) |

### The tail scan (escalating backward scan)

In real sessions the tail is routinely filled with housekeeping records -- attachments (several
KB each), `ai-title`, `file-history-snapshot`. A fixed single 16KB window never reached a
meaningful entry and returned `unknown`, which left Tier 4's working/completed verdict and the
chat's pending-answer gate silent for practically every real session (measured: a 25KB session
where a 627B user message was followed by five attachments totalling ~24KB).

`scanSessionTailState()`
(`packages/server/src/modules/transcripts/sources/entryHelpers.ts`) now widens the window in
stages.

| Item | Value |
|---|---|
| Scan window stages (`TAIL_STATE_SCAN_WINDOWS`) | 16KB → 64KB → 256KB |
| Escalation trigger | Only when that stage yielded no meaningful entry at all |
| Termination | A meaningful entry was found / the window reached the head of the file (`hasOlder === false`) / the largest window (256KB) was exhausted, giving `unknown` |
| Total read ceiling | **672KB** (= 2 × (16+64+256)KB). Each stage costs at most two passes over its window: a newline probe plus the actual read |

Each stage re-reads a larger window from EOF rather than paging further back from the previous
one. `readBeforeWindow` is called with `maxExpandWindows: 1`, which disables its oversize-line
window expansion (by default it reaches back up to 8× the requested size), so the backward
reach is strictly capped at 256KB from the end of the file -- without that cap a measured 1.7MB
synchronous read was possible. A single record larger than 256KB leaves no newline in any
stage and therefore ends as `unknown`.

### Safety mechanisms

1. Tier 4 is an **additive, working-only verdict** -- idle/offline fall through to Tier 3, so an
   unlinked window never silences the tiers above it
2. When the probe keeps failing, a snapshot older than **60 seconds since the last success**
   (`PROCESS_PROBE_MAX_AGE_MS`) is not acted on. A failure means "no fresh answer", not
   "nothing is running", but a stale answer must not keep a stopped agent lit forever
3. For a key whose execution run has just ended, Tier 4 is disabled until the probe observes it
   not running (so the stop transition is not swallowed)

## 7. Stop-transition reasons

The `agent:activity` notification payload includes `windowId?: number` (the `windows` table primary key, present when resolvable). `supervisor:ready` similarly includes `windowId?: number`. Push notification deep-link URLs include `windowId=` alongside the legacy `server` / `target` params.

Every running → stopped transition carries a **stop reason**. The UI's "finished" rows are
generated from `completed` only (interrupts, deletions and offline are not completions).

| reason | Origin | UI treatment |
|---|---|---|
| `completed` | supervisor active→idle / hook Stop / Tier 2 working→idle / Tier 4 observing `terminal_final` (including synthesized) | Creates a "finished" row (kept as set in Settings; re-completion updates it and marks it unconfirmed again). Sends a completion push notification |
| `interrupted` | The tail ends on an interrupt marker (stop button / Esc) | No finished row |
| `api_error` | Tier 2 detected a Claude API error message on the pane screen (§4). The agent has stopped, but not by completing normally | No finished row. Sends an "Stopped due to an API error" notification |
| `deleted` | The tmux window disappeared (once, on the live→gone edge) or the `windows` row was deleted. A rename or sleep keeps the row and is not a deletion | Any matching finished row is removed immediately |
| `offline` | The process vanished, the crash failsafe fired, or the supervisor sent `child_exit` / disconnected | No finished row |
| `unknown` | A stop with no terminal evidence (e.g. the activity heuristic simply going stale) | No finished row |

`completed` and `interrupted` are only adopted when the observation passes a freshness gate
(within `COMPLETION_SYNTHESIS_MAX_AGE_MS`).

## 8. Timing constants

| Constant | Value | Meaning |
|---|---|---|
| `POLL_INTERVAL_MS` | 5s | The monitor's evaluation tick (the granularity of Tiers 2/3) |
| `START_CONFIRM_ADVANCES` | 2 | Activity advances required to confirm a Tier 3 start |
| `START_WINDOW_TICKS` | 4 ticks (≈20s) | Width of the sliding window those advances are counted in |
| `UNKNOWN_HOLD_MS` | 30s | How long the previous status may be held while a screen check keeps answering `unknown` |
| `SCREEN_CHECK_CONCURRENCY` | 4 | Maximum `capture-pane` calls in flight per server |
| `PROCESS_PROBE_REFRESH_MS` | 15s | Background refresh interval of the Tier 4 snapshot |
| `PROCESS_PROBE_MAX_AGE_MS` | 60s | A cache older than this since the last successful probe is not used |
| `ACTIVITY_THRESHOLD_SEC` | 30s | Tier 3's activity freshness window (both for staying running and for stopping) |
| `SESSION_ACTIVITY_WINDOW_MS` | 120s | Tier 4's freshness window for the last meaningful entry |
| `COMPLETION_SYNTHESIS_MAX_AGE_MS` | 30s | Acceptance window for a synthesized `completed` transition |
| `OPERATION_ATTRIBUTION_TTL_MS` | 90s | Grace period for attributing a synthesized completion to a just-ended execution run |
| `LAST_TRANSITION_TTL_MS` | 30min | How long the "last transition" memo is kept for the diagnostics panel (never read by the judgment path) |
| supervisor keepalive | 15s | Activity frame resend while active (state recovery after a hub restart) |
| Finished row retention | 60min by default (30min–7 days) | Settings → Notifications; the frontend provider applies it on load, periodically, and on save. Confirmed rows (with `seenAt`) are also capped by count (default 10) |

In E2E, `AZITO_E2E_FAST_INTERVALS=1` shortens **observation periods only** (tick 1.5s, probe
3s, cache TTL 2s). Judgment thresholds (`PROCESS_PROBE_MAX_AGE_MS` 60s, `UNKNOWN_HOLD_MS` 30s,
`COMPLETION_SYNTHESIS_MAX_AGE_MS` 30s, `SESSION_ACTIVITY_WINDOW_MS` 120s) keep their
production values -- shortening them would make E2E exercise different semantics from
production.

## 9. Reading the diagnostics panel

Settings → System → **Activity detection diagnostics** (3s refresh, read-only; the API is
`GET /api/debug/activity`).

| Display | Meaning |
|---|---|
| `tier0_supervisor` | A frame from the *current* supervisor connection decides this state (evidence generation already checked) -- objective proof that the supervisor really is detecting it |
| `tier0_mux` | The mux itself (misao, §13) reported this state. The `mux` material on the row carries the mux's own rule name (`exit` / a profile name / `title` / `bytes`), shown next to the tier chip |
| Supervisor column "no frame received" | The connection is alive but no activity frame has arrived yet (an old supervisor build, or right after a reconnect). A lower tier is deciding in the meantime |
| `tier1_hook` … `tier4_probe` | That tier's fallback decided the state. A lot of `tier4_probe` rows means the supervisor / hook wiring is worth checking |
| `none` (while running) | Running by execution-run registration (registered = running; not a detection tier's verdict) |
| `heldForStopHook: true` | A misao idle held back while waiting for the Stop hook (§13): the mux says idle but the row still reads as working (up to 4s). The screen check still runs during the hold, so a blocked pane shows blocked at once |
| `refinedBy: tier1_hook_stop` | A marker that a Claude Stop hook confirmed a misao `tier0_mux` `idle` as a completion (§13). `decidedBy` stays `tier0_mux` |
| `refinedBy: tier2_title` | A marker that Tier 2's screen classification refined a Tier 0 `idle` row into `blocked` (on a misao window, a `tier0_mux` `working` row as well, §13). `decidedBy` deliberately stays at the deciding tier -- read the row as "Tier 0 idle + Tier 2 blocked" |
| Last transition | The most recent transition and its reason (§7) -- the trail for "why did it disappear" |

Rows are sorted by state (working → blocked → idle → offline → none). A `tier0_supervisor` row
with no `evidenceAt`, or one older than the supervisor's `connectedAt`, is rewritten to
undecided on the frontend (`isStaleTier0`).

### Display-condition gate

The diagnostics panel is not always visible. It exposes developer-facing internals, so its UI
entry points only appear where this holds (`isDiagnosticsEnabled()`):

```
diagnosticsEnabled = (deployMode === 'source') || (updateChannel === 'rc')
```

That is, a **source checkout** or an **rc channel** environment. The result rides on the
update-status response as `diagnosticsEnabled`, and the frontend treats it **fail-closed**
(hidden while unfetched or on fetch failure). The API (`GET /api/debug/activity`) itself is
unconditional -- only the UI entry points are gated.

### Status bar entry point

Without navigating to Settings, the panel opens as a floating dropdown from the status bar's
"Activity" item (positioned between the Hub item and the focused-server item).

| Element | Behavior |
|---|---|
| Dot | No non-offline rows → off / any row decided by an event-driven tier (`tier0_supervisor` / `tier1_hook`) → accent / otherwise (fallback tiers only) → dimmed |
| Polling | 3s while open, 30s while closed |
| Contents | A compact view. Offline rows are hidden and only their count is shown in the footer; "show all →" links to the full table in Settings |
| Row click | Opens the corresponding task / terminal. It uses the notification center's navigation-aware opener, so it works from a global page outside the workspace as well (each row carries `projectId`) |

## 10. The interaction (question) lifecycle

When an agent blocks on AskUserQuestion, the chat view shows the question. The card shows **the picker read from the terminal screen**
(question text, header and numbered options), and the numbers are the ones the terminal draws, so the option the user sees and the number sent
are the same thing by construction. Only one shape can be answered from the chat -- a picker that reads as one question, single select, at most
9 options; any other shape (several questions, multi select, previews, a shape that cannot be confirmed) and a screen that cannot be read are
shown in full and the user is pointed to the terminal.

```
PreToolUse hook (azito-question.sh, matcher AskUserQuestion)
   |  "open" signal WITH the question text and the question's ID (tool_use_id)
   |                              Notification hook (azito-interaction.sh)
   |                                 |  "open" signal WITHOUT the text or an ID (~1 min later)
   v                                 v
POST /api/webhooks/agent-interaction  ->  InteractionMonitor opens the pending state
   |
   |  (the window's screen is read on a timer: the picker the question's pane shows now is read as a structure and kept, with its fingerprint)
   +--> picker read from the screen, answerable shape (one question, single select): an answer card (the screen's picker; choose an option, then press Send; an ID is not needed)
   +--> other shapes, or a picker that cannot be read: a question card (the hub's content, else the screen's picker, shown whole + an open-terminal button)
   +--> no content and no picker read: the "waiting for an answer" banner (with the reason when known)
   |
   |  (meanwhile Tier 2's screen rules classify the same pane as blocked, so the activity
   |   display stays running-as-blocked and no completed transition is emitted)
   v
Choose an option (changeable, nothing sent yet) -> the Send button
   -> POST /api/transcripts/window-signal { action: 'answer', key, fingerprint, toolUseId?, paneId }
   |  question-ID (when it has one) / pane checks (isAnswerClaimable), then the pane's screen is read again: is the fingerprint of the picker shown
   |  now exactly the one received, and is the number one of its options? (verifyAnswerScreen), then the question is claimed
   |  (claimPendingAnswer) and a single digit key is sent. If any step fails nothing is sent:
   |  a failed check is 409; a screen that is certainly not the picker, whose picker had been seen, closes the question and is 409 question_screen_gone;
   |  a screen that cannot be read or a picker not seen yet is 503 question_screen_unreadable; a picker that differs from what the card showed keeps the
   |  question and is 409 question_screen_changed (with the picker read again); a number out of range is 400
   v
The sent card lingers on screen (spinner); if the screen has not moved on after 20 s it says it
   |  cannot confirm and points to the terminal. Its progress (the question sent, the answer chosen,
   |  the confirmation deadline) is held outside the card (useAnswerSubmission in ConversationView)
   |  from the moment sending starts, so a poll that reports the question gone before the response
   |  arrives, and unmounts the card, does not lose it
   |  the transcript gets the tool_result carrying that question's ID, which closes the pending state (the ID only follows the question and closes it)
   v
Chat renders the canonical answered (✓ on the chosen option) / declined card
```

The chat view polls about every 2 seconds and derives this state from `pendingInteraction` /
`pendingQuestion` in the `GET /api/transcripts/:agent/:id` response.

### When a question card appears

`pendingQuestion` is nested strictly **inside** the `pendingInteraction` gate, so a card can
never appear under broader conditions than the banner.

| Gate | Condition |
|---|---|
| Worker type | If the `workerType` profile's `interactionSignal` is `none` (e.g. codex), the monitor is not consulted at all and `pendingInteraction` is false |
| Pending exists | `InteractionMonitor.getPendingSnapshot(windowId)` (one read gives the identity, content, reason, the picker read from the screen and the reason it cannot be answered). A question the hub does not know is taken up from the transcript when exactly one unanswered AskUserQuestion call is at its end and exactly one pane of the window shows a picker: its ID is tied to that picker (see "Taking a question up from the transcript"). |
| Session tail | `getSessionTailState(sessionId).state === 'in_progress'` (uses the tail scan of §6 -- this gate was silent for practically every session while the window was a fixed 16KB) |
| Content present | If the signal carried validated `content`, or the picker could be read from the screen, `pendingQuestion` (`questions` = what the hub holds, empty when none; `screen` = the screen's picker: header, question, options with `number` / `label` / `description`, and `fingerprint`). Otherwise only `pendingInteraction` (the banner). When the reason there is no content is known, `pendingContentIssue` (`too_large` / `invalid_shape` / `no_node`) is attached to the banner. |
| Answerable shape | Returned by the server as `pendingQuestion.answerable` (`InteractionMonitor`'s `questionBlocker`, the same decision `claimPendingAnswer` applies). The **screen's picker is one question, single select** (see "Answerable shape (from the screen)" below), the pane is known, and the hub's content, when there is one, does not say "several questions / multi select / previews / not AskUserQuestion". 1-9 options. Other shapes carry `terminalOnlyReason` (`multiple_questions` / `multi_select` / `preview` / `option_count` / `not_ask_user_question`, and `pane_unknown` = a question read back from the transcript whose pane is not known, `screen_unreadable` = the screen's picker has not been read yet, has not been readable for several looks in a row, or its shape cannot be confirmed (this includes a screen with no cursor mark or several of them); it becomes answerable again once it reads, `cursor_on_free_input` = the terminal's cursor is on an item Claude Code adds (a free-input row such as `Type something.`); moving it back to an option makes it answerable) and the content (the hub's, else the screen's picker) is shown with a pointer to the terminal. Whether the question has an ID does not matter. |
| After a failed send | The card stays, with the reason (question already closed: 409 `question_not_current`; the terminal no longer showed the question: 409 `question_screen_gone`; the screen could not be read, nothing sent: 503 `question_screen_unreadable`; the terminal differs from what the card showed, nothing sent: 409 `question_screen_changed`; a failed request) as `role="alert"` and points to the terminal. **Only `question_screen_unreadable` and `question_screen_changed` can be sent again** (nothing was sent for certain, so the user chooses again and presses Send again). The `question_screen_changed` answer carries the `pendingQuestion` read again (picker and fingerprint); the card is replaced by it and **the choice is cleared** ("The terminal changed. Choose again"). The other 409s and a failed request are not retried (they may have been sent, or it is no longer a question; a second digit would leak into the next input). **A choice held by the send is carried over only to a card with the same fingerprint**: when the screen changes after a 503 (the fingerprint changes) and the card is rebuilt, the old number is not used and the user chooses again (Send stays disabled until then); a kept card of a failure that cannot be sent again shows no old choice either when the fingerprint differs. The kept card of a failure that can be sent again is not shown when the question now is a pointer to the terminal (the unreadable state lasted `UNREADABLE_LOOKS_LIMIT` looks, it became several questions, and so on): the pointer is shown instead (`selectCard` in `pendingQuestion.ts`). A 409 `question_screen_changed` that arrives after the conversation (window, pane or transcript) was switched does not replace the card (the old conversation's question must not enter the new one). Send stays focusable (only `aria-disabled`) after it is pressed. |

Note: when classifying the session tail, an unanswered AskUserQuestion `tool_use` record is kept (unlike the display path, which strips it). Stripping it made the preceding preface text look like the tail, yielding `terminal_final` and no question card. Once answered, the matching tool_result (an interaction) sits later in the tail, so nothing changes. Display (`readSession` / `readSessionBefore`) still strips the `tool_use`.

### Preconditions and conventions per stage

| Stage | Behavior |
|---|---|
| Question hook (PreToolUse) | `harness/hooks/azito-question.sh` (on Windows, `azito-hook.mjs question`). It is registered in `~/.claude/settings.json` as a **PreToolUse hook with the matcher `AskUserQuestion`** (`setup.sh` / `setup.mjs`; an earlier PermissionRequest registration is taken out when the harness is installed again). PreToolUse fires for every tool call before the picker opens, and also under a mode that skips permissions (`bypassPermissions`). Its input carries `tool_use_id` (the call's ID) and `tool_input`. **A PermissionRequest input has no `tool_use_id`** (read from the Claude Code 2.1.332 bundle: `PreToolUse` is `{hook_event_name, tool_name, tool_input, tool_use_id, ...}`, `PermissionRequest` is `{hook_event_name, tool_name, tool_input, permission_suggestions, mcp_server?, ...}`), so it cannot identify a question. The hook forwards the stdin payload's `tool_input` (`questions`: 1-4, each `{question, header, multiSelect, options: [{label, description, preview}]}`) without dropping content, and adds `tool_use_id` as `toolUseId` (the question's identity; only when it matches `^[A-Za-z0-9_.:-]{1,200}$`; it is added when the content cannot be carried too, `contentDropped`). The `preview` text is not carried, only `hasPreview` |
| Must remain a pure observer | A PreToolUse hook can steer the tool call (allow, deny, its input) through what it prints on stdout, so this hook writes **nothing** to stdout on any path and always exits 0. Every non-AskUserQuestion tool call returns immediately, before any work |
| Notification hook | `azito-interaction.sh`. It cannot obtain the question text or its ID and only reports *that* an answer is awaited, arriving about a minute later. Both signals open the pending state of the same pane, but **a signal without an ID neither replaces nor inherits a question that has one** (it only advances `lastSignalAt`): putting such a signal's content on the question would put the old question's identity on whatever it announces |
| Nothing in argv | Neither the token nor the question text may appear in curl's argv (`ps` exposes it to every local user). The payload goes through stdin via `--data-binary @-`; the token through `--config <(...)` (process substitution). No temp file is left behind and the token is never another process's argument |
| TMUX_PANE precondition | Every hook exits 0 when `TMUX_PANE` is empty. Under a supervisor, the re-export of §2 satisfies this |
| Role of the ID | A question is **tracked** by Claude Code's `tool_use` ID (`toolUseId`): the transcript's answer line (`tool_result`) closes it, a signal with the same ID is the same question, another ID replaces it, and the answer carries it so the monitor can check it is the question the card was for (otherwise 409 `question_not_current`, nothing sent). **The ID does not decide which picker the digit goes to** (that is the fingerprint below). A question without an ID (an older hook, the Notification hook only) can be answered too, once its picker is read from the screen and the pane is known (the answer carries no ID; the monitor's question must have none either). A signal without an ID never overwrites or inherits a question that has one. `openedAt` is when the hub learned of the question; it is for display and keys the card of a question without an ID. |
| Pane binding | The pending state records the `paneIndex` the signal fired from. The client-supplied `paneId` is never trusted directly; it is resolved to a tmux pane index first and then matched. In a multi-pane window the pane the client names is not necessarily the one holding the picker, and a digit sent elsewhere would contaminate whatever prompt is running there |
| Sendable keys | A single digit (`1`-`9`), the number of an option read from the screen, and only for the answerable shape above. The items Claude Code adds after the options (`Type something.`, and `Chat about this` under a rule; choosing one opens free input) are not options and their numbers are not sent. Several questions (tabs and a Submit step), multi select (toggles then a confirm) and previews (a digit only moves the cursor and Enter is needed, read from the Claude Code 2.1.332 bundle) have no screen sample or specification in the repository to check a key sequence against, so they are not sent from the chat and the user is pointed to the terminal. |
| Atomic validation | Question ID (when it has one), pane and question shape are all validated in the same single step as the claim (`claimPendingAnswer`); when it fails, the pending state is not cleared. A claim closes the question and returns a ticket: if the key then cannot be sent (the pane is gone, or sending throws) `restore()` puts the question back and the reason is returned, so a question is never closed when no key reached the pane |
| Screen check before sending | Just before a digit key is sent, the pane's screen is read to confirm the AskUserQuestion picker is still showing (`WindowInputService.verifyAnswerScreen`; the test is `classifyQuestionScreen` in `questionScreen.ts`, the shared screen rules are unchanged). The result has **three values**: (1) picker (the key hint `Enter to select · ↑/↓ to navigate · Esc to cancel` is at the end of the screen and an option row is present), (2) certainly something else (a permission prompt, the agent's idle or working screen, the picker scrolled up with other output after it, or the hint followed by another line, such as a shell prompt under the leftover picker of an agent that died), (3) cannot tell (the hint is missing or cut off, nothing readable, and so on). **Only (2), for a question whose picker had been seen, closes the question and returns 409 `question_screen_gone`.** (3), a screen that cannot be read, and a pane that is not Claude keep the question and return 503 `question_screen_unreadable`; nothing is sent in any of them. The hint is matched after line breaks and runs of whitespace are folded into one space, so a narrow terminal that wraps it between words still reads as the picker (the shared `blocked_form` rule is not used because it searches without undoing the wrap). When the whole hint is there, a picker whose options are Yes and No is still the picker and is not taken for a permission prompt (only a screen without the hint is judged a permission prompt; a Yes / No question whose hint is cut off is (3)). A bare shell in the foreground is not the question screen (2). An **unknown** foreground command (a Windows misao pane and similar hosts, where it usually cannot be had) is no reason to stop: the screen decides (the check still stops when the window's worker type is known to be other than Claude). Real samples are `packages/shared/src/__fixtures__/claude-2.1.263/blocked-ask-*`. This stops a digit being typed into whatever runs in the pane after the agent ended without a Stop hook (kill, OOM, a dropped connection). The check also confirms the picker is **the one the user was shown**: the picker on the screen is read **as a structure** (`readQuestionPicker` in `pickerReader.ts`, see the next row) and the number is sent only when the **fingerprint of the picker shown now is exactly the one the answer carried**, the shape is still one question / single select, and the number is within that picker's options. **It is not compared with the question the hub holds** (the screen is the truth: the number is read from the screen, so if the screen is what the card showed, the option the number picks is the same). Outcomes: not readable as a structure (treated like a screen that cannot be read or a footer that is missing) -> 503 `question_screen_unreadable`; readable but the fingerprint differs (the next question, one character of an option, another number of options, another pane width) -> 409 `question_screen_changed` (the response carries the `pendingQuestion` read again and the monitor's picker is updated to it, so the card is replaced and the user chooses again); a number out of range -> 400 `option_out_of_range`. The cursor on `Type something.` / `Chat about this` (`cursor_on_added_item`) and ten or more options (over `MAX_DIGIT_KEY_OPTIONS`) are also `changed` (409 `question_screen_changed`; the card becomes a pointer to the terminal) even when the fingerprint matches. **An answer accepted while the hub holds no screen (`screen` is absent) is not sent either unless this re-read finds a single-select picker with the options within the limit and the fingerprint equal** (accepting does not decide whether to send). Nothing is sent and the question stays in each case. **What this guarantees**: a digit is sent only when the fingerprint of the picker on the screen now is the fingerprint of the picker the user saw (question text, header, labels, descriptions, numbers, order, count and the pane width: one character of difference and nothing is sent). **What remains**: (0) when the cursor is on `Type something.` / `Chat about this` (a free-input row) a digit key is typed into the input instead of choosing (in the Claude Code 2.1.332 bundle the key handler returns before its digit handling when the focused item is an input item). The fingerprint leaves the cursor out, so it cannot show this; the reader records the cursor's row and, when it is on an added item, **the picker is not answered** (`shape: cursor_on_added_item` -> reason `cursor_on_free_input`, the card points to the terminal). Moving the cursor back to an option makes it answerable again; (1) the race between the check and the key (the user answering in the terminal, or the screen changing, in that gap) is not closed; (2) the fingerprint is the sameness of how the screen is drawn, so **another question with exactly the same text** (the same question asked twice in a row, say) cannot be told apart (the digit then means the same thing); (3) the ID does not decide the destination, so when the monitor's question (ID) and the picker on screen are different questions (the next call of the same message, say) the card still shows the screen's picker and the digit goes there, which is what the user sees; (4) a question whose text itself draws a whole key hint line plus a rule and a header line (a fake picker top) leaves the start of the range not uniquely fixable from the screen: the range can be read from the fake header and part of the real question text then stays out of the fingerprint and the card (only whoever writes the question text can make such a screen; it is not blocked and is recorded here as a remaining case). **A line under the key hint** is (2) only when it is certainly a shell prompt (`user@host:~/work$`, `C:\work>`, `PS C:\work>`, a lone `$`); any other line (Claude Code may draw a configured status line there) makes it (3). Whether a status line is drawn under the picker could not be settled from the samples or from reading the 2.1.332 bundle, so this errs on the side of not closing. The pane list and the copy-mode exit are done before the screen is read, and nothing waits between the check and the key (`sendAnswerKey`). The short gap between the check and the key, in which the user could answer in the terminal and the digit reach the input, is not closed: it needs support on the terminal side. **A question whose picker was never seen** (the PreToolUse hook fires before the picker is drawn) is not ended by a screen that is not the picker, and not by time either (see the periodic screen check): it is neither closed nor remembered as closed, and a 503 that can be sent again is returned (`pickerSeen` in `InteractionMonitor`, set when the check before an answer matched, when the question was taken up, which requires the picker to be on screen, or when the periodic screen check below saw that picker) |
| Reading the picker and its fingerprint | `readQuestionPicker(screen)` in `pickerReader.ts` starts from the last key hint on the screen (`splitAtKeyHint`) and goes up. Its material is only the lines from the last "top rule + a header line with a check box mark (`☐` ...)" above the hint to the hint, and it returns `{ header, question, options: [{ number, label, description }], shape, fingerprint }`. A picker left in the scrollback and what the user said are never material. The range is the question text under the header (how wrapped lines are joined is for display only: lines are joined with one space, and with nothing where a line that reaches the right edge is cut at a wide character such as full-width text; **the original whitespace cannot be known, so nothing safety-relevant is decided from it**) and the `N. label` rows from the last `1.` (a row starts with `❯ ` or two spaces; numbers run 1, 2, 3... without a gap; a line indented three or more columns is the previous row's description; a label that wrapped cannot be told from a description by indent and shows up in the description, a difference of display only). It is not readable (null) when numbers skip or repeat, there are three or more rules, a header mark line appears twice, a pair of a rule and a header mark line above the range is not followed by a whole key hint line (a line, with wraps folded, that starts with `Enter to select` and ends with `Esc to cancel`; the words `Esc to cancel` inside a question line do not count) (the question text holds a rule and a header, so where the range starts cannot be fixed; an earlier picker with a whole hint line after it is scrollback and is skipped), a row-shaped line sits in the question text, or the header line, the question text or the `1.` row is missing. The items Claude Code adds after the options (`Type something.`, `Chat about this`) are not options. **The fingerprint** is a SHA-256 of the **raw lines** from the top rule to the last line of the key hint (ANSI removed, trailing whitespace removed; the position of whitespace, indents, blank lines and the width of the rules are kept as they are). **The only thing left out is the cursor**: the `❯ ` of an option row is turned into two spaces before hashing (it moves when the user presses an arrow key in the terminal); the row the cursor is on is recorded separately and a cursor on an added item makes the `shape` `cursor_on_added_item`. A change of pane width changes the rule's width and so the fingerprint (it is read again and shown again). Tests read it from the real samples (`claude-2.1.263/blocked-ask-80x24.txt`, `-120x50.txt`): screens that differ only in the cursor have the same fingerprint; one character of an option, the number of options, the question text or the width changes it. |
| Answering all of the questions at once | Several questions, and multi-select ones, can be answered together from the chat on the screen of Claude Code 2.1.355 and later only (`answersAsSet: true` in the view; sent as window-signal's `action: 'answer_set'` with `answers`, the numbers per question). The conditions are `isAnswerSet`: a `toolUseId` and the content, at most 9 options, names that differ (white space aside), no previews, and a header on every question when there are several. `runAnswerSequence` (`answerSequence.ts`) goes back to the first question with Left, answers with digits (a single-select question then moves on, a multi-select one toggles), moves on from a multi-select question with Right, and presses `1` (Submit answers) on the review, or Enter on `Submit` for a lone multi-select question. A cursor on `Next` / `Submit` / the empty free input is first moved back to an option with Up. **No key is sent unless the screen read just before it is the expected question** (header, text and options compared with the content without white space), and it stops when a key's effect is not seen within 5 seconds. The key that submits is sent only when the review (which lists checked options in the order they were checked, and quotes a name holding a comma or `"`) lists the chosen answers. Meanwhile `holdForAnswer` holds the question (a second answer gets 409), and another question, or the end of this one, stops it before the next key. When it stops the question stays open: 409 `question_answer_incomplete` if keys were sent, 503 `question_screen_unreadable` if none were; sending again starts over from the first question. The short race between a check and its key remains |
| The screen of Claude Code 2.1.355 and later | The picker was redrawn as an "Ask" panel, so the rows around this one (reading and fingerprint, answerable shape) and the hint text describe **earlier versions**; the panel is read by `askPanel.ts` (where it is) and `askPanelReader.ts` (what it holds), with the samples in `claude-2.1.356/`. It is: a rule from the first column; right under it `Ask · header` (several questions: `Ask  header ✔   header   Submit`); the question (one that wraps has `│ ` on every line); the `N. label` rows; the one item Claude Code adds, `Type something else`; and the hint (`↑/↓ to navigate · enter to select · esc to cancel`, which changes with the row under the cursor and loses its start in a narrow pane). Everything inside is indented, so a rule or a header in the question's text is not taken for the panel's. It is `single_select` only with one header, no check boxes, the added item last, exactly one cursor mark on an option row, and `enter to select` in the hint. The fingerprint leaves out the cursor mark and the hint |
| Answerable shape (from the screen) | `shape` is decided from the screen alone (the hub's content only vetoes). **`single_select`**: the header line is `☐ header` (one mark, no arrows or Submit), no option label starts with a check box (`[ ]`, `☐` ...), and both items Claude Code adds (`Type something.` and `Chat about this`) are there, as in the samples. **`cursor_on_added_item`**: the shape of `single_select` with the cursor on `Type something.` / `Chat about this` (not answered; see "What remains" above). `single_select` requires **exactly one cursor mark (`❯ N.`) and that mark on an option row**; a screen with no mark or several marks is `unrecognized` (where a digit would go cannot be told, so it is not answered). **`multiple_questions`**: the header line has `←` / `→` or two or more marks (tabs and a Submit step), or the key hint is `Tab/Arrow keys to navigate` (in the Claude Code 2.1.332 bundle the hint changes from `↑/↓ to navigate` to this only when there are two or more questions). **`multi_select`**: an option label starts with a check box. **`unrecognized`**: anything else (an answered or submitted header `☒` / `✔`, only one of the two added items, ...). Anything but `single_select` is not answered and the user is pointed to the terminal (the check-box form has no sample and is a guess, but a picker that does not satisfy "one `☐` header and both added items" falls on the side of not being answered). If the hub's content says several questions, multi select, previews (`hasPreview`) or a tool other than AskUserQuestion, it is not answered even when the screen looks like single select (a veto only; having no content or no ID is not a reason). A question whose pane is not known (`paneIndex` null) is not answered either. |
| Time of a signal | Every hook stamps its activity / interaction / question / session request with `occurredAtMs`, the moment it fired in epoch ms on that host's clock (bash: `date +%s%3N`, else perl, and the field is left out when neither works; the Node hook: `Date.now()`). Hooks post in the background, so a UserPromptSubmit that happened before a question can arrive after it. The server does not close a question for a progress signal whose `occurredAtMs` is **before** the question's open (equal times do close). Only hooks of the same host are compared, never the hub's clock. A signal or question from an older hook with no time closes / is closed as before. A signal with the same ID keeps that question's time and `openedAt`. An invalid value (not an integer, negative) is logged and treated as no time |
| Periodic screen check | A window that holds a question (an ID or content is not required) is looked at on each read of the transcript (the chat's polling), **at most once per 4 seconds per window** (`SCREEN_WATCH_INTERVAL_MS`): `watchQuestionScreen` in `questionTranscriptSync.ts` -> `WindowInputService.probeQuestionScreen` -> `InteractionMonitor.applyScreenProbe`. It reads the foreground command and screen of each pane of the window (up to 8, the question's own pane first). **When the question's pane is known and its picker reads, it stops there** (the other panes are not read: `shown` does not need them); `ended` / `gone` need every pane, so only then are all read. The worker type, when the window has none, is decided once per look, not per pane. The result has 5 values: `shown` (the question's pane, or any pane when it is not known, shows a readable picker: **the picker read is kept as what the card shows and what the fingerprint comes from**, and `pickerSeen` is set); `ended` (**every pane of the window was looked at** and each is a bare shell) -> **closes** the question even if no picker was ever seen (the agent ended); `gone` (every pane was looked at and none certainly shows a picker, not all bare shells) -> closes it if a picker had been seen; a question never seen is **not closed** (never by time: it may not be drawn yet); `unreadable` (a picker is on the screen but cannot be read, or only another pane has one) and `unknown` (the screen cannot be read, another line follows the hint, a pane not known to be Claude, no panes, **a pane was not looked at**) -> **nothing closes**, but `UNREADABLE_LOOKS_LIMIT` (3) of these in a row drop the picker read last and the card becomes the `screen_unreadable` **pointer to the terminal** (an "answerable" card does not keep returning 503). When the picker reads again (`shown`) it is answerable again. A result is applied only if the question is still the same **generation** (`PendingState.generation`: a new number each time another question opens, unchanged by a signal for the same question) as when the look started. A question with no ID cannot be told from the next by ID, so when the next ID-less question opens during a look, the previous one's `ended` / `gone` does not close it (the same goes for what the answer route reads again and the picker-seen marks). The hub bounds the rate only per window ID (one look per 4 seconds); it does not serialise looks across windows or hosts, so looks at different windows can run at the same time. A failure that is expected in the ordinary course (the mux or the agent is unreachable, a command failed) is logged with `warn` and counts as `unknown` for that look, and the conversation is still returned (any other exception is not swallowed). Windows of agent servers use the same path: the screen is taken through the existing mux driver (`captureScreen`). The cost, per window holding a question, is one pane listing plus each pane's foreground command and `capture-pane` per 4 seconds (2 calls for one pane; a window with no worker type adds one process listing and one pane pid), and nothing for a window with no question. A question closed this way goes into the recently closed IDs. |
| Closing the pending state | Neither by the clock nor by how far the transcript was read. (1) the chat answered it (`claimPendingAnswer`), (2) **the transcript holds a `tool_result` for that question's ID** (`askUserQuestions.answeredIds` of `getSessionTailState`; the polling read passes it to `InteractionMonitor.closeQuestion`)). **Absence from the transcript is not proof that a question ended**: the lists are cut at a cap (16 unanswered calls, 512 answered IDs; `askUserQuestions.truncated`) and `held: 'unknown'` (neither the call nor the result is in the part that was read) is possible, so **other questions listed as unanswered, or the held ID's call not being in the list, close nothing** (a replacement is the job of the open signal with a new ID). The read is given the ID the hub holds (`getSessionTailState(sessionId, heldToolUseId)`; for an agent, `GET .../tail?held=<ID>`) and only `held: 'answered'` closes it. Only **main-conversation** lines are read (`isSidechain` sub-agent lines are left out; a `tool_use` is an assistant row, a `tool_result` a user row), and an answer line (a `tool_result` ID) counts even when its call line is outside the window. All of this applies only when the transcript is **the window's current conversation** (the one `WindowSessionResolver` resolves); when that cannot be established, or it is another conversation, nothing changes. The read position (`nextOffset`) is not used: it also moves for bookkeeping lines (`ai-title`, `mode`, `file-history-snapshot`, ... which appear between a tool call and its result in 12-32% of cases). When the ID is not visible in the last 256KB of the transcript (not written yet, or older than the window) nothing happens, (3) the agent in the same pane moved on (UserPromptSubmit / Stop / SessionStart activity hooks -> `releaseOnAgentProgress`; only the pane that asked is released (a question restored from the transcript with an unknown pane is released by any pane of the window), and a signal that happened before the question opened does not release it ("Time of a signal" above). A misao SessionStart releases it too, including on the early-return path where `AgentActivityMonitor` holds the event, once the pane resolves), (4) the `windows` row disappeared (checked on read, and swept on every open signal so the map cannot grow), (5) an open signal of another ID in the same window (it replaces), (6) a `cancel` signal (reserved, no caller yet), (7) the agent's pane fell back to a bare shell (when an agent is killed, runs out of memory or loses its connection no Stop arrives: `AgentActivityMonitor` looks at each window's foreground command on every pass and `app/wiring.ts` connects that to `InteractionMonitor.clearUnlessSignaledSince`, passing the hub's time just before the window list was taken as the time of the look; a question opened or reminded of after it is a newer one and stays; a pane whose foreground command is unknown, as on a Windows misao pane, is not taken as a shell), (8) the pre-send screen check found for certain that the picker is not showing, for a question whose picker had been seen (`closeIfPickerSeen`; a question that was replaced while waiting is left alone), (9) the periodic screen check (the row above) found for certain that no picker is showing (`applyScreenProbe`). The IDs of the last 64 closed questions are remembered and not taken up again while the transcript still shows them unanswered. The state is in memory only |
| Taking a question up from the transcript | When there is no pending state with an ID (the hub restarted, a signal was missed, or only signals without an ID arrived), and the end of the conversation record (256 KB, raw lines) holds **exactly one** main-conversation AskUserQuestion `tool_use` without a `tool_result` (in a list that was not cut short), **and exactly one pane of the window shows a readable picker**, the call's ID is tied to that picker and the question is taken up (`questionTranscriptSync.ts`, `WindowInputService.findPickerScreen(windowId)`). The call's input is **not compared** with the picker: the ID only serves to track the question (its answer line closes it), and whether it can be answered is decided by the screen (when the input is not an AskUserQuestion shape the card is made from the screen alone). It is not taken up when two or more calls wait (an abandoned one, or several asked in one message), the list was cut short, no picker is on the screen (an abandoned question), or two or more panes show a picker: which ID, or which pane, it is cannot be told. **The record cannot tell which pane**, so only a window with one pane can answer it, as that pane. The pane from the restore (null for several panes) is used and the pane a signal without an ID named is not inherited (it may be another question's pane). A window with several panes gets the content and a pointer to the terminal only (`pane_unknown`); a signal with an ID that arrives later gives it the pane. At most one attempt per window per 10 seconds. An older agent (that reports `answeredIds` only, and the earlier `open` shape too) uses `answeredIds` only to decide that a question is closed (no restore, since there is no list) and a malformed new shape is not used and is left in `console.warn`. Nothing happens for Codex. |
| Sibling window rows | Several `windows` rows can point at the same tmux target (a project-owned row and a task-owned row). One signal opens the pending state on every matching row, and closing is symmetric across all of them |
| Content wins | A question with an ID is never overwritten by a signal with no ID, whether it has content or not (an answerable card never degrades to a banner or to a question that cannot be answered). Among questions with no ID, a contentless reminder from the same pane keeps the earlier question's content and `openedAt` |
| Content that cannot be carried | Never dropped silently. The hook sends the reason as `contentDropped` (`too_large`: over 262144 characters, `invalid_shape`: not an AskUserQuestion shape, `no_node`: the POSIX hook host has no node). The hub validates at the webhook boundary (the Zod schema in `interactionContent.ts`: 4 questions, 24 options per question, text length limits, `ASK_USER_QUESTION_MAX_QUESTIONS` and siblings): over a limit is `too_large`, a wrong shape `invalid_shape`, each logged with a `warn`. The signal itself is always accepted and the chat shows the banner with the reason |
| Dropped signals are recorded | When an open signal matches no window (a misao pane no registered window owns, or no agent window at the tmux coordinates), the hub logs a `warn` (server name, window hints, never the token) and answers `{ ok: true, recorded: false, reason: 'window_not_found' }` (the hooks ignore the body, so their behavior is unchanged). A recorded signal answers `recorded: true` |
| Older hooks | A hook update reaches a user's machine only by reinstalling the harness. Signals of an older `azito-question.sh` (a PermissionRequest registration, no ID) and of the Notification hook are accepted and behave as before. **Without an ID a question can still be answered from the chat when its picker is read from the screen and its pane is known** (the answer carries no ID; the fingerprint of the screen decides the destination). A question whose pane is not known (restored for several panes) is not answered. Reinstalling moves the registration to PreToolUse and signals then arrive with an ID, so the transcript's answer line closes the question reliably; the old PermissionRequest registration is removed on reinstall. A signal without an ID never damages a question with an ID ("Content wins"). |
| declined | Not an API action. It is derived from the transcript -- an Esc rejection (`User rejected tool use`) or a free-text resolution in the CLI. The terminal-side action is canonical |
| Zero-answer results | A `tool_result` yielding zero usable string answers (`answers` empty, or every value non-string) is not treated as `answered`. The UI could show neither a ✓ nor a declined note, so it is rendered as a raw tool row rather than an interaction |

### Related APIs

| Purpose | Endpoint |
|---|---|
| Hook → server signal (with question text) | `POST /api/webhooks/agent-interaction` (Bearer is `AZITO_WEBHOOK_TOKEN`) |
| Question fetch (polling) | `GET /api/transcripts/:agent/:id?offset=&windowId=` → `{ ..., pendingInteraction, pendingQuestion?: { questions, screen?: { header, question, options: [{ number, label, description }], fingerprint }, openedAt, toolUseId?, answerable, terminalOnlyReason? }, pendingContentIssue? }` |
| Answer submit | `POST /api/transcripts/window-signal` body `{ windowId, paneId, action: 'answer', key: '1'..'9', fingerprint, toolUseId? }` (`fingerprint` is required, 64 lower-case hex digits; `toolUseId` only when the question has an ID) |
| Decline | No dedicated endpoint (performed in the terminal and surfaced via the transcript) |

`window-signal` validation returns 400 (`Invalid windowId` / `Invalid paneId` /
`Invalid action` / `Invalid key` / `Invalid toolUseId` / `Invalid fingerprint` / `option_out_of_range`),
404 (`Window not found` / `Pane not found`), 409 (`question_not_current` /
`question_screen_gone` / `question_screen_changed`, which carries the `pendingQuestion` read again) and
503 (`question_screen_unreadable`).

## 11. Support per server type

There are two server types, `local` and `agent` (`ssh` is legacy: migration 058 rewrites
existing rows to `ssh_disabled`).

| Feature | local | agent (remote) | Basis |
|---|---|---|---|
| Tier 0 supervisor | Yes | Yes | `shouldSupervise()` does not look at the server type at all (only `windowType === 'agent'`). Signals arrive over HTTP from the supervisor process |
| Tier 1 hooks | Yes | Yes | The hook scripts simply curl the hub; there is no server-type gate |
| Tier 2 pane classification | Yes | Yes | `TmuxClient.listSessions` / `capturePane` abstract the transport |
| Tier 3 activity heuristic | Yes | Yes | Same as above |
| Tier 4 probe | Yes | **No** | Needs local `ps` and direct reads of session JSONL under `~/.claude/projects`. `WindowActivityStatusService` narrows to local-server windows, and `WindowSessionResolver.getActivityStatus()` returns offline for non-local |
| Session resolution | Yes | **No** | Non-local skips the whole resolution ladder and returns `reason: 'unsupported_server'` |
| Transcript display | Yes | **No** | Transcripts are only scanned under the local `~/.claude/projects`, so the matching tmux pane is always local |
| Chat question card / answering | Yes | **Effectively no** | The path itself has no server-type gate (the hook curls any hub, and pane resolution reaches remote servers through `TmuxClient`). But the card's gate requires the session tail state, and reading that is local-only, so in practice it only works on a local server |

In short, **activity detection itself works on remote (agent-type) servers through Tiers 0-3**,
while Tier 4 and the chat features (transcript display, question cards, chat answering) are
local-only. On a remote agent-type server, how well the supervisor (Tier 0) and hooks (Tier 1)
are wired directly determines detection accuracy.

> Note: the "tier1 / tier2 / tier3" wording in `WindowSessionResolver`'s comments refers to
> *session-resolution* priorities (window link / task link / cwd match) and is a different
> numbering from the activity tiers in this document.

## 12. E2E coverage

`npm run e2e` (fully isolated harness, LLM-free fake agents, assertions through the real UI)
permanently locks in the following.

| Scenario | Property it protects |
|---|---|
| Tier 0 real-time | A working title lights it up within 3s; idle turns it off and produces a `completed` finished row |
| AskUserQuestion wait | A waiting-for-answer screen stays running as blocked and creates no finished row → once resolved, a `completed` finished row (blocked refinement) |
| Higher-tier idle is not overwritten | Keeping the transcript fresh after completion does not re-light it (the ladder guarantee) |
| Respawn does not light up | A session with only housekeeping produces neither a running nor a finished state |
| Interrupt is not completion | A tail ending on an interrupt marker creates no finished row (reason=`interrupted`) |
| Deletion prunes | Deleting a window removes the finished row immediately (reason=`deleted`) |
| Chat answering | Tapping an option in chat answers the AskUserQuestion |
| Smoke | Login → project creation → window registration → listing |

Corresponding specs: `e2e/specs/activity.spec.ts`, `e2e/specs/question-answer.spec.ts`,
`e2e/specs/smoke.spec.ts`. misao windows (§13) are covered by `e2e/specs/misao.spec.ts` (with its own daemon on a temporary
socket), which checks the `pane.state`-driven working row and the finished row produced by process exit.

## 13. misao windows

Windows whose `mux_ref.kind` is `misao` (local servers, and agent servers that have misao: each through its own daemon connection and its own `MisaoActivityBridge`) are served by the misao daemon instead of
tmux. For tmux servers nothing below is created and the tmux behavior above is unchanged.

- **No supervisor.** `shouldSupervise(serverType, windowType, muxKind)` is false for a misao
  window, so no `tui-supervisor` is launched and `azs` (which sees `$MISAO_PANE_ID` and no
  `$TMUX_PANE`) execs the command directly. The daemon does the Tier 0 job.
- **Tier 0 mux.** `MisaoPaneStateEvents` subscribes to the daemon's `pane.state` events and
  `MisaoActivityBridge` feeds them to `AgentActivityMonitor.recordMuxSignal()`: `working` →
  working, `blocked` → blocked, `idle` → idle, `exited` → `done` (a `completed` stop, after which
  the key is released to the lower tiers), anything else → `unknown` (lower tiers decide). The
  pane is resolved to its window with `PaneHandleResolver` (pane id → `pane.info` → mux ref →
  `windows.mux_ref`); only the window's **first pane** is adopted, so a shell pane split beside
  the agent never overwrites it. A pane whose window row is registered later is re-resolved on
  `sessions:updated` (for up to 60s). On a gap and on every reconnect the whole `pane.list` is
  re-read (`agentState` / `decidedBy`); while the connection is down every misao-derived key is
  `unknown`.
  A `working` decided by `bytes` is excluded from Tier 0 when the first pane's foreground command is a
  known shell (an unknown command and title / profile decisions are unchanged). An empty codex title is
  `unknown` and falls through to the lower tiers (tmux normally supplies the hostname as a non-empty
  title, which is classified as idle).
  When the window is absent from the listing for a tick (including a listing failure), bytes-based working is not excluded.
  After an empty title falls through, the diagnostics row's `decidedBy` for a misao window becomes `tier3_heuristic` or another lower tier and the stop reason as `unknown` (tmux reports `completed`).
- **Blocked refinement.** The Rust core (misao 0.3.0 and later) also reports `blocked` in `pane.state`, from its
  bundled claude / codex profiles (mapped to blocked as above). A working / idle row can still hide a prompt, and a
  not-yet-updated 0.2.0 (Node) daemon never reports `blocked`, so for a misao window the screen is read the same way as
  the Tier 0 idle refinement (§1), but through the window's mux ref and `driver.captureScreen`
  (first pane) instead of tmux coordinates, and **without the title pre-check**: a `tier0_mux`
  `working` row whose screen shows a waiting-for-answer prompt becomes `blocked` (still
  `decidedBy: tier0_mux`, with `refinedBy: tier2_title`), and a `tier0_mux` `idle` row does the
  same via the existing idle refinement, announcing no completion. One direction only; an
  unreadable screen holds the previous status (`heldStatusOnUnknown`). A misao window with no
  `mux_ref` is never guessed from a tmux target -- its screen check is `unknown`.
- **Completion by the Stop hook.** A misao `idle` alone is not evidence of completion, but a
  Claude Stop hook confirms it: when the window's latest hook is a `stop` that arrived after the
  latest `working` report, the `tier0_mux` idle row stops with `completed` and carries
  `refinedBy: tier1_hook_stop` (`decidedBy` stays `tier0_mux`). An idle after a hook `start` with
  no Stop yet, or an idle after the pane went working again following the Stop, is a plain idle.
  The blocked screen refinement wins: a blocked pane announces no completion. misao reports idle for a Claude window
  the moment the title leaves the spinner for `✳`, while the Stop hook travels as a detached curl,
  so the idle often arrives first. When the window's latest hook is still a `start` (no Stop yet),
  the idle is therefore held back for a short grace (`MISAO_STOP_HOOK_GRACE_MS`, 4s): the key stays
  running and nothing is announced; a Stop within the grace (after the blocked check) announces
  `completed` exactly once, and without one the idle is announced as a plain idle (a later Stop
  does not rewrite it). With no hook, or a Stop already received, nothing is held. Only misao hooks from
  the window's **first pane** are recorded (the `misaoPaneId` route; a split pane's Claude start / Stop is ignored, the tmux route is unchanged), and the screen check still runs during the hold, and a
  hook that lands while a tick is running is evaluated again right after it. Agents without hooks (codex etc.) still complete only on
  `exited`.
- **Hooks.** With `$TMUX_PANE` absent and `$MISAO_PANE_ID` (`p_` + 26 ULID characters) set, the
  three hook scripts send `misaoPaneId` instead of the tmux fields. The hub resolves the window
  through `PaneHandleResolver` and records the Tier 1 hook state / opens the pending question on
  it. An unknown pane (including one that cannot be resolved because the daemon is unreachable)
  answers 200 and records nothing; a malformed id is 400. With the flag off `misaoPaneId` is
  ignored and the tmux fields stay required.
- **Diagnostics.** `GET /api/debug/activity` rows carry `mux: { status, decidedBy?, at }`, and the
  panel shows `tier0 misao`.

## 14. Subagent conversations

In a Claude Code chat, select a subagent belonging to the window's current parent session to view
its conversation. Subagent conversations are read-only; return to the parent conversation to send a
prompt. The selection is kept only while the view is open and is not restored later. A status that
cannot be determined from metadata is shown as unknown.

The harness's `SubagentStart` and `SubagentStop` hooks send authenticated notifications that prompt
the list to refresh. Status comes from the conversation files and metadata, not the notifications.
The list is also refreshed periodically if hooks are missing, although file updates can be delayed.
On an agent server, an older agent without this feature reports `agent_outdated`; update the agent to
use it.
