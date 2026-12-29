import type { ITaskRepository } from '../tasks/Task';
import type { CliConversationHooks } from './CliConversationHooks';
import type { ExecuteTaskUseCase } from '../tasks/execution/ExecuteTaskUseCase';
import { ACTIVITY_THRESHOLD_SEC } from '../tasks/execution/WorkerWaiter';
import type { AgentWindow, IWindowRepository, Window } from '../windows/Window';
import { isAgentWindow } from '../windows/Window';
import type { TmuxSession, TmuxWindow } from '../tmux/types';
import { windowSpecMatches } from '../tmux/types';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { AgentActivityStopReason } from '../notifications/NotificationEvent';
import { classifyPaneState, CLASSIFIABLE_AGENT_TYPES, type PaneAgentState } from './paneStateClassifier';
import { windowKey, asPaneHandle, isSameWindowTarget, muxRefFromTmuxTarget, muxPaneIndex, hasPaneNumber, type MuxPaneIndex, type PaneOrdinal, type MuxWorkspace, type MuxRef, type MuxDriverKind } from '@azito/shared';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { resolveInterval } from '../../shared/testIntervals';
import { RenamedTargets } from '../../shared/renamedTargets';
import type { PaneHandleResolver } from './PaneHandleResolver';
import { isBareShellCommand } from '../../shared/os/shellCommands';
import { serverSupportsMux } from '../servers/muxKinds';

/** The `sessionErrors` entry of one mux of a server that could not be listed while the server's other muxes were. */
function kindSessionErrorKey(serverName: string, kind: MuxDriverKind): string {
  return `${serverName}\u0000${kind}`;
}

/** A listed session plus the mux it lives in (stamped by the routing driver; a tmux and a misao session can share a name). */
type LiveSession = TmuxSession & { kind?: MuxDriverKind };

function workspacesToTmuxSessions(workspaces: MuxWorkspace[]): LiveSession[] {
  return workspaces.map(ws => ({
    kind: ws.kind,
    name: ws.name,
    attached: ws.attached,
    windowCount: ws.windowCount,
    created: ws.created,
    windows: ws.windows.map(win => ({
      index: win.index,
      name: win.name,
      active: win.active,
      panes: win.panes.map(p => ({
        index: p.index,
        ordinal: p.ordinal,
        command: p.command,
        commandKnown: p.commandKnown,
        title: p.title,
        width: p.width,
        height: p.height,
        active: p.active,
        pid: p.pid,
      })),
      activity: win.activity,
      ref: win.ref,
    })),
  }));
}

/** Split a stored `session:windowSpec[.pane]` target into its session and window parts. */
export function parseWindowTarget(target: string): { sessionName: string; windowSpec: string } {
  if (target.startsWith('%')) {
    return { sessionName: '', windowSpec: '' };
  }
  const colonIdx = target.indexOf(':');
  const sessionName = colonIdx === -1 ? target : target.slice(0, colonIdx);
  const windowSpec = colonIdx === -1 ? '' : target.slice(colonIdx + 1);
  return { sessionName, windowSpec };
}

/** Match a single (non-composite) spec against a window's index or name — see windowSpecMatches. */
function specMatchesWindow(spec: string, windowIndex: number, windowName: string): boolean {
  if (!spec) return false;
  return /^\d+$/.test(spec) ? spec === String(windowIndex) : spec === windowName;
}

/**
 * Extract the pane index named by a `windowSpec[.pane]` target, if any. Mirrors
 * windowSpecMatches's own precedence: the raw spec is tried first (a window
 * literally named `foo.1` has no pane suffix), and only if that fails to match
 * do we treat a trailing `.digits` as a pane index.
 */
/** The `.N` of a stored target: tmux's own pane number, never an ordinal. */
function extractPaneIndex(windowSpec: string, windowIndex: number, windowName: string): MuxPaneIndex | null {
  if (specMatchesWindow(windowSpec, windowIndex, windowName)) return null;
  const m = windowSpec.match(/\.(\d+)$/);
  if (!m) return null;
  const stripped = windowSpec.slice(0, -m[0].length);
  return specMatchesWindow(stripped, windowIndex, windowName) ? muxPaneIndex(parseInt(m[1], 10)) : null;
}

/**
 * Confirm the window still exists in a live `listSessions` snapshot.
 *
 * When `muxRef` is given, matching is done by comparing the serialized ref
 * against each live window's `ref` field across all sessions.
 *
 * Falls back to the legacy `parseWindowTarget` → session name → windowSpec
 * path when no `muxRef` is given or the ref-based search finds nothing.
 */
export function findLiveWindow(sessions: LiveSession[], target: string, muxRef?: MuxRef): TmuxWindow | null {
  if (muxRef) {
    for (const s of sessions) {
      for (const w of s.windows) {
        if (w.ref && w.ref.kind === muxRef.kind && w.ref.workspace === muxRef.workspace && w.ref.window === muxRef.window) return w;
      }
    }
  }
  // Name matching only within the window's own mux (rows without a ref are tmux).
  const kind = muxRef?.kind ?? 'tmux';
  const { sessionName, windowSpec } = parseWindowTarget(target);
  const session = sessions.find((s) => s.name === sessionName && (s.kind === undefined || s.kind === kind));
  if (!session) return null;
  return session.windows.find((w) => windowSpecMatches(windowSpec, w.index, w.name)) ?? null;
}

/**
 * Narrow a window's panes to the ones relevant to a target: the pane named by
 * the target's `.<index>` suffix when it still exists, otherwise every pane
 * (conservative: err toward considering the window rather than losing a
 * legitimate agent window whose pane suffix no longer resolves).
 */
function selectRelevantPanes(panes: TmuxWindow['panes'], paneIndex: MuxPaneIndex | null): TmuxWindow['panes'] {
  const targeted = paneIndex === null ? panes : panes.filter((p) => hasPaneNumber(p, paneIndex));
  return targeted.length > 0 ? targeted : panes;
}

/**
 * True when at least one relevant pane's foreground command is not a bare
 * shell (any OS's: see `isBareShellCommand`). A shell's presence must NOT count
 * as "agent running": merely focusing a pane and typing still bumps tmux's
 * `window_activity`, so activity freshness alone over-detects. `paneIndex`
 * narrows to the specific pane named by the target's `.<index>` suffix; when it
 * names a pane that no longer exists, or the target has no pane suffix, all
 * panes are considered (conservative: err toward "still running" rather than
 * losing a legitimate agent window).
 *
 * A pane whose foreground command is unknown (`commandKnown === false`, misao on
 * Windows: `command` is only the launch command) counts as non-shell here, so
 * "unknown" is not mistaken for "shell" by Tier 1's failsafe and Tier 2.
 * `strict` (Tier 3 only) judges such a pane by its launch command instead, which
 * keeps the activity-advance heuristic from over-detecting a bare shell.
 */
function hasNonShellForegroundPane(panes: TmuxWindow['panes'], paneIndex: MuxPaneIndex | null, strict = false): boolean {
  return selectRelevantPanes(panes, paneIndex).some((p) => (p.commandKnown === false && !strict) || !isBareShellCommand(p.command));
}

/**
 * OSC title of the pane the pane-state classifier (Tier 2) should read: the
 * active pane among the ones `selectRelevantPanes` narrows to, falling back
 * to the first relevant pane if none is marked active. Returns null (never
 * an empty string) when there is no relevant pane at all, so the classifier
 * can tell "no data" apart from "title observed empty".
 */
function getRelevantPaneTitle(panes: TmuxWindow['panes'], paneIndex: MuxPaneIndex | null): string | null {
  const relevant = selectRelevantPanes(panes, paneIndex);
  const pane = relevant.find((p) => p.active) ?? relevant[0];
  return pane ? pane.title : null;
}

function getRelevantPaneName(panes: TmuxWindow['panes'], paneIndex: MuxPaneIndex | null): string | undefined {
  const relevant = selectRelevantPanes(panes, paneIndex);
  const pane = relevant.find((p) => p.active) ?? relevant[0];
  if (!pane) return undefined;
  return pane.title && pane.title !== pane.command ? pane.title : pane.command;
}

export interface AgentActivityEntry {
  serverName: string;
  target: string;
  running: true;
  source: 'operation' | 'manual' | 'supervised';
  /**
   * True only while this key is a registered execution run of a Unit (a task
   * AZITO is driving). `taskId` cannot answer this: a `windows` row keeps its
   * `task_id` long after the run ends, so a manually launched agent in such a
   * window carries a taskId while being nothing to do with a running task.
   * Consumers that want "was this agent launched by hand?" must read this flag,
   * not `taskId == null`.
   */
  operation: boolean;
  taskId?: number;
  label?: string;
  labelSource?: 'auto' | 'user';
  taskTitle?: string;
  workerType?: string;
  windowType?: string;
  paneTitle?: string;
  paneCommand?: string;
  projectId?: number;
  /**
   * Set when a title-aware source resolved the pane's state: either the
   * pane-state classifier (Tier 2, see paneStateClassifier.ts) or a
   * supervisor whose own TitleStateTracker reported a status alongside its
   * activity signal (Tier 0). `'blocked'` means the entry is still a running
   * entry (`running: true`) but the agent is stalled on a permission/confirm
   * prompt rather than actively working — distinct from a plain "working"
   * entry, whose `status` may be undefined for sources that cannot
   * distinguish blocked from working (hooks, the Tier 3 heuristic, and
   * pre-title-tracker supervisors).
   */
  status?: 'working' | 'blocked';
  paneName?: string;
  windowId?: number;
}

/**
 * Event-driven activity signal delivered by a Claude Code hook
 * (`harness/hooks/azito-activity.sh`) via `POST /api/webhooks/agent-activity`.
 * Identifies the tmux pane the hook fired from — resolved against the
 * `windows` table (not a live tmux query) since the hook already ran inside
 * that exact pane.
 */
/** The pane a hook ran in and when, as it said them. */
export interface HookPane {
  pane: string;
  /** Nanoseconds of the pane's machine; not sent by every hook. */
  timestamp?: string;
  /** The `claude` that ran the hook, on the pane's machine; not sent by an older harness. */
  claudePid?: number;
}

export interface AgentHookSignal {
  serverName: string;
  sessionName: string;
  windowIndex: number;
  windowName: string;
  paneIndex: number;
  event: 'start' | 'stop' | 'session';
  muxPaneRef?: string;
  /** Claude Code session id from the hook's stdin; updates the agent window's agent_session_id when it changed. */
  sessionId?: string;
  claudeConfigDir?: string;
  claudeConfigDirExplicit?: boolean;
  hookTimestamp?: string;
  claudePid?: number;
}

interface HookState {
  status: 'running' | 'idle';
  at: number;
}

interface SupervisorState {
  status: 'running' | 'idle';
  at: number;
  serverName: string;
  target: string;
  taskId: number | null;
  label: string | null;
  /**
   * Title-derived agent status reported by the supervisor's own
   * TitleStateTracker ('blocked' = stalled on a permission prompt).
   * Undefined for supervisors predating the title tracker, or while their
   * byte-heuristic fallback is in use — treated as plain working.
   */
  agentStatus?: 'working' | 'blocked';
}

const POLL_INTERVAL_MS = resolveInterval(5_000, 1_500);

/**
 * How long a misao `idle` whose window's latest hook is still a `start` is held back (the key stays
 * running, nothing announced) waiting for the Claude Stop hook. misao judges idle the moment the
 * title leaves the spinner, while the hook is a detached curl, so the Stop often trails the idle by
 * a moment. When the grace runs out without a Stop the idle is announced as a plain idle.
 */
const MISAO_STOP_HOOK_GRACE_MS = 4_000;

/**
 * Number of activity advances (not necessarily consecutive) required, within
 * the trailing START_WINDOW_TICKS window, before a manual candidate is
 * confirmed as running. A single advance is indistinguishable from a tmux
 * focus-triggered TUI redraw (focusing a pane and leaving it bumps
 * `window_activity` exactly once) — that must NOT count as "running". Two
 * advances within the window (whether back-to-back or spaced out, e.g. a
 * burst-style agent that only writes output every ~15s) are enough to
 * distinguish a genuinely working agent from a one-off redraw.
 */
const START_CONFIRM_ADVANCES = 2;

/**
 * Width, in ticks, of the sliding window used to collect activity advances
 * (~20s at POLL_INTERVAL_MS=5s). Advances older than this window are pruned
 * before checking START_CONFIRM_ADVANCES, so a lone advance that is never
 * followed up (the focus-redraw case) ages out and is forgotten, while an
 * agent whose output is merely intermittent (e.g. writes at 0s and 15s) still
 * accumulates enough advances inside the window to be confirmed — the
 * previous "N consecutive ticks" rule required every tick to advance and
 * missed exactly this intermittent-output case.
 */
const START_WINDOW_TICKS = 4;

interface ActivityHistory {
  lastActivity: number;
  advanceTicks: number[];
}

/**
 * Tier 4 source: process/transcript-based liveness for windows that no
 * event-driven source covers (a hand-launched `claude`/`codex` pane with
 * neither a supervisor nor the Claude Code hooks wired). Structurally
 * satisfied by `WindowActivityStatusService.list()`; declared here as a
 * minimal port so this module does not depend on the windows/transcripts
 * implementation.
 */
export interface ProcessActivityProbe {
  list(): Promise<ProcessActivityProbeEntry[]>;
}

/**
 * One window's Tier 4 answer. Besides the coarse status it carries the *ending*
 * the probe observed in the session transcript — `completedAt` (the agent's
 * final response, a genuine completion) and `interruptedAt` (a stop/interrupt
 * marker). Those are what let the monitor label a `running: false` transition
 * with a reason instead of guessing, and let it synthesize a `completed`
 * transition for a turn so short that no tick ever saw it working (P3).
 */
export interface ProcessActivityProbeEntry {
  serverName: string;
  target: string;
  status: 'working' | 'idle' | 'offline';
  completedAt: number | null;
  interruptedAt: number | null;
  taskId?: number;
  projectId?: number;
  label?: string;
  /**
   * Diagnostics-only passthrough (GET /api/debug/activity): how the probe
   * classified the session transcript's tail and when that entry was written.
   * Typed as a plain string here so this port stays independent of the
   * transcripts module's own TailState union. Never read by the ladder.
   */
  tailState?: string;
  lastEntryTimestampMs?: number | null;
}

/**
 * Answer of a pane *screen* check (see readScreenVerdict). `'unknown'` is a
 * genuine third answer, not a synonym for `'not_blocked'`: a failed
 * `capture-pane` or an unavailable tmux snapshot means "could not look", and
 * folding it into "not blocked" is what would announce a completion for a pane
 * that is still sitting on a prompt.
 */
type ScreenVerdict = 'blocked' | 'error' | 'not_blocked' | 'unknown';

/** Cached outcome of a key's screen checks — see screenVerdict(). */
interface ScreenCheckState {
  /** Tick this key was last checked on, and what that check answered. */
  tick: number;
  verdict: ScreenVerdict;
  /** `window_activity` observed by the last *successful* check. */
  okActivityAt?: number;
  /** Wall-clock second that successful check ran at (see screenVerdict's reuse rule). */
  okCapturedAtSec?: number;
  /** Start of the current run of 'unknown' answers; cleared by any success. */
  unknownSince?: number;
}

/**
 * How long a key may keep the status it already had while its screen check
 * keeps failing. Long enough to ride out a transient tmux/capture error (the
 * failure mode this hold exists for), short enough that a permanently
 * unreadable pane cannot pin a stale running row forever — past it, the tier's
 * own verdict stands again.
 *
 * NOT shortened by AZITO_E2E_FAST_INTERVALS: it is a judgment threshold, not an
 * observation period (same reasoning as PROCESS_PROBE_MAX_AGE_MS).
 */
const UNKNOWN_HOLD_MS = 30_000;

/**
 * How long a window of a mux that could not be listed (while the server's other mux could) keeps its previous state.
 * Longer than UNKNOWN_HOLD_MS: it covers a misao daemon restart / reconnect, not one unreadable screen. Past it the
 * window is judged from the listing again (so a daemon that never comes back ends as gone, like before).
 */
const MUX_UNAVAILABLE_HOLD_MS = 120_000;

/**
 * Maximum `capture-pane` calls in flight per server. The screen checks of
 * different windows are independent, so running them one after another makes a
 * tick cost the sum of every pane's round trip — on an ssh/agent server that is
 * what pushes a tick past its interval and makes the `ticking` guard drop the
 * next one. Bounded rather than unbounded so a server with many agent windows
 * cannot open a burst of simultaneous tmux calls against one transport.
 */
const SCREEN_CHECK_CONCURRENCY = 4;

/** Run `tasks` with at most `limit` in flight. Order of completion is irrelevant to callers. */
async function runWithConcurrency(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (next < tasks.length) {
      await tasks[next++]();
    }
  });
  await Promise.all(workers);
}

/** Only a first pane whose foreground command is known to be a shell; an unknown command or window is not. */
function isFirstPaneKnownShell(window: TmuxWindow | null): boolean {
  const firstPane = window?.panes[0];
  return !!firstPane && firstPane.commandKnown !== false && isBareShellCommand(firstPane.command);
}

/** Whether the window lives in the misao mux: told by the window's own ref, not by the server's default mux. */
function isMisaoWindow(w: Pick<AgentWindow, 'muxRef'>): boolean {
  return w.muxRef?.kind === 'misao';
}

/**
 * The pane a screen check reads. tmux windows are addressed by their stored
 * tmux coordinates; a misao window has no such coordinates, so its first pane
 * is found through the window's mux_ref — and a misao window without one is
 * unreadable (null), never guessed from a tmux target.
 */
export function screenTargetFor(
  w: AgentWindow,
  window: TmuxWindow,
  paneNumber: MuxPaneIndex | null,
): { ref: MuxRef; ordinal: PaneOrdinal } | null {
  if (isMisaoWindow(w)) return w.muxRef ? { ref: w.muxRef, ordinal: 1 } : null;
  // The driver reads by ordinal: the pane with the target's number gives it. No such pane: unreadable.
  const ordinal = paneNumber === null ? 1 : window.panes.find((p) => hasPaneNumber(p, paneNumber))?.ordinal;
  return ordinal === undefined ? null : { ref: w.muxRef ?? muxRefFromTmuxTarget(w.tmuxTarget), ordinal };
}

/** Mux-native agent status values (e.g. pane.agent_status_changed). */
export type MuxAgentStatus = 'working' | 'idle' | 'blocked' | 'done' | 'unknown';

/** Which rung of the ladder decided a key's state on the last tick. */
export type ActivityDecidedBy =
  | 'tier0_supervisor'
  | 'tier0_mux'
  | 'tier1_hook'
  | 'tier2_title'
  | 'tier3_heuristic'
  | 'tier4_probe'
  /**
   * No tier spoke for this key: either nothing observed it at all, or it is a
   * registered execution run with no supervisor attached, whose "registered =
   * running" assumption is the run registry's, not a detection tier's.
   */
  | 'none';

/** The state that decision produced. `'none'` = nothing decided this tick. */
export type ActivityDecidedState = 'working' | 'blocked' | 'error' | 'idle' | 'offline' | 'none';

/**
 * A lower rung that refined — never overruled — the deciding tier's state.
 * `tier2_title` turns a Tier 0 `idle` into `blocked` (see refineTier0IdleKeys);
 * `tier1_hook_stop` marks a misao `idle` that a Claude Stop hook confirmed as a
 * completion (see misaoStopHookCompleted).
 */
export type ActivityRefinedBy = 'tier2_title' | 'tier1_hook_stop';

interface ActivityDecision {
  serverName: string;
  target: string;
  taskId?: number;
  decidedBy: ActivityDecidedBy;
  state: ActivityDecidedState;
  /** See ActivityDiagnosticEntry.evidenceAt. */
  evidenceAt?: number;
  /** See ActivityDiagnosticEntry.heldForStopHook. */
  heldForStopHook?: boolean;
  /** See ActivityDiagnosticEntry.refinedBy. */
  refinedBy?: ActivityRefinedBy;
}

/** A hook-driven change of a window's agent_session_id (`from` is null when none was recorded). */
export interface SessionUpdate {
  from: string | null;
  to: string;
  at: number;
  event: AgentHookSignal['event'];
}

/** One key's read-only diagnostic view — see AgentActivityMonitor.diagnostics(). */
export interface ActivityDiagnosticEntry {
  serverName: string;
  target: string;
  taskId?: number;
  state: ActivityDecidedState;
  decidedBy: ActivityDecidedBy;
  /**
   * When the signal this decision rests on was received (currently recorded for
   * Tier 0 only, where it is the supervisor signal's own timestamp). Lets a
   * consumer tell a decision made from the *current* supervisor connection apart
   * from one still carried over from a previous connection on the same key —
   * a supervisor state survives until its next signal, so a reconnect would
   * otherwise keep showing "decided by Tier 0" against a connection that has
   * sent no frames yet.
   */
  evidenceAt?: number;
  /**
   * Set when a lower rung refined the deciding tier's state without taking the
   * decision from it: `'tier2_title'` on a row whose Tier 0 supervisor reported
   * `idle` while the pane's screen showed a user prompt, i.e. read as
   * "Tier 0 idle + Tier 2 blocked". `decidedBy` deliberately stays at the
   * deciding tier — see refineTier0IdleKeys().
   */
  refinedBy?: ActivityRefinedBy;
  /**
   * A misao `idle` is being held back (the key still reads as running) for up to
   * MISAO_STOP_HOOK_GRACE_MS, waiting for the turn's Stop hook; see the Tier 0 mux rung of collect().
   */
  heldForStopHook?: boolean;
  hook?: { lastSignalAt: number; lastEvent: 'start' | 'stop'; matchedBy?: 'muxPaneRef' | 'windowSpec' };
  /** The mux's last reported agent state; `decidedBy` is the mux's own rule name (e.g. misao's exit / title / bytes / a profile). */
  mux?: { status: MuxAgentStatus; decidedBy?: string; at: number };
  /** The last agent_session_id update a hook signal caused for this key. */
  sessionUpdate?: SessionUpdate;
  probe?: {
    status: 'working' | 'idle' | 'offline';
    tailState?: string;
    lastEntryTimestampMs?: number | null;
    completedAt: number | null;
    interruptedAt: number | null;
    /** Age of the last *successful* probe snapshot, not of this entry alone. */
    snapshotAgeMs: number | null;
  };
  lastTransition?: { running: boolean; reason?: AgentActivityStopReason; at: number };
}

/**
 * Why a key stopped being reported as running (re-exported from the
 * notifications module, where the WS payload type lives, so consumers of the
 * monitor do not have to reach across modules for it):
 * - 'completed'    supervisor active→idle, hook Stop, Tier 2 working→idle, or
 *                  Tier 4 observing a fresh `terminal_final`.
 * - 'interrupted'  Tier 4 observed a fresh interrupt marker (stop button/Esc).
 * - 'deleted'      the tmux window (or its `windows` row) is gone.
 * - 'offline'      the agent process disappeared / the server is unreachable.
 * - 'unknown'      no source could tell (e.g. the Tier 3 activity heuristic
 *                  simply going stale).
 */
export type { AgentActivityStopReason };

/**
 * How stale the Tier 4 snapshot may get before a refresh is kicked off. The
 * probe walks `ps`/tmux per window, so it must not run on every 5s tick; it is
 * refreshed in the background (never awaited inside collect()) and read from
 * cache, which bounds a Tier 4 state change's visible latency to roughly this
 * interval plus one poll interval — well under the 60s poll × 60s cache phase
 * problem of the removed client-side polling path.
 */
const PROCESS_PROBE_REFRESH_MS = resolveInterval(15_000, 3_000);

/**
 * Maximum age of the last *successful* probe snapshot that Tier 4 will still
 * act on. A failing probe keeps its previous snapshot (a failure is "no fresh
 * answer", not "nothing is running"), but that snapshot must not keep a
 * stopped agent lit forever: past this age Tier 4 goes silent and the key
 * falls through to the Tier 3 heuristic, which reads live tmux state.
 *
 * NOT shortened by AZITO_E2E_FAST_INTERVALS: this is a judgment threshold
 * ("how old an answer may be before it stops counting as evidence"), not an
 * observation period, so shortening it would make E2E exercise different
 * semantics from production.
 */
const PROCESS_PROBE_MAX_AGE_MS = 60_000;

/**
 * How recent a probe-observed completion must be for the monitor to synthesize
 * a `completed` transition for a key that was never seen running (the "turn too
 * short for any tick to catch it" case). Bounded to a couple of production probe
 * cycles so that a completion which happened long before the hub started — or
 * before this window was ever polled — does not manufacture a stale "finished" row.
 *
 * Deliberately a standalone constant rather than `2 * PROCESS_PROBE_REFRESH_MS`:
 * it is a judgment threshold, so it must keep its production value even when
 * AZITO_E2E_FAST_INTERVALS shortens the refresh interval (see above).
 */
const COMPLETION_SYNTHESIS_MAX_AGE_MS = 30_000;

/**
 * How long after an execution run leaves `getRunning()` a synthesized
 * completion for its key is still attributed to that run. Only needs to cover
 * the gap between the run ending and the probe cycle that observes its final
 * transcript entry, so it is kept just above one probe max-age.
 */
const OPERATION_ATTRIBUTION_TTL_MS = 90_000;

/**
 * Keys that left this tick's inventory, with their window. `announce` is false when the window still exists under
 * another key or asleep: its cached state is dropped, but nobody is told it was deleted.
 */
type DeletedKeys = Map<string, { windowId: number; announce: boolean }>;

/**
 * How long a key's last announced transition is kept for the diagnostics panel.
 * Purely a display memo — nothing in the judgment path reads it.
 */
const LAST_TRANSITION_TTL_MS = 30 * 60_000;

interface CollectResult {
  next: Map<string, AgentActivityEntry>;
  /** Why each key that could have been running is not — see collect(). */
  reasons: Map<string, AgentActivityStopReason>;
  /** `windows` rows that vanished on this tick (one-shot; see emitTransitions). */
  deletedKeys: DeletedKeys;
  /**
   * Which rung decided each key, for diagnostics only. Written at the same
   * rungs that already record `reasons`, read by nothing in the judgment path.
   */
  decisions: Map<string, ActivityDecision>;
}

/** Inverse of windowKey() — server names never contain `::`, targets may not either. */
function splitWindowKey(key: string): [serverName: string, target: string] {
  const idx = key.indexOf('::');
  return [key.slice(0, idx), key.slice(idx + 2)];
}

/**
 * Polls agent liveness every 5 seconds and publishes `agent:activity`
 * NotificationBus events on state transitions only. Two candidate sources:
 * - Operation runs (ExecuteTaskUseCase.getRunning()) — registered = running,
 *   no heuristic needed; these take priority over manual detection.
 * - Manually launched agent windows (windows table, windowType 'agent') —
 *   confirmed to still exist in a live `listSessions` snapshot (one call per
 *   server per tick), then considered running when that window's activity is
 *   fresher than ACTIVITY_THRESHOLD_SEC (shared with WorkerWaiter) AND its
 *   foreground pane command is not a bare shell (see hasNonShellForegroundPane
 *   — a focused shell echoing keystrokes also bumps window_activity). Stale
 *   `windows` rows pointing at long-gone windows are simply not found and
 *   treated as idle — see findLiveWindow.
 *
 * A third, highest-priority source (Tier 0) sits above both — and is also a
 * candidate source in its own right, not just a refinement of the other two:
 * `tui-supervisor` processes report `active`/`idle`/exit directly via
 * `SupervisorRegistry` ('activity'/'child_exit'/'disconnected' events,
 * bridged in by recordSupervisorSignal()). A live Tier 0 signal for a key is
 * authoritative: on a manual (windows-table) key it skips the hook/heuristic
 * logic entirely, on an operation-covered key it refines the coarse
 * "registered = running" into the supervisor's actual active/idle state
 * (source 'supervised'), and — critically — a key with NEITHER a `windows`
 * row NOR an operation run (e.g. a manually launched `azs claude` pane with
 * no prior `windows` entry) still becomes a full snapshot entry purely from
 * the supervisor connection itself; see collect() step 3 /
 * collectPureSupervisedEntries(). Because "a supervisor is connected" is
 * itself the ground truth, a supervisorStates entry is never pruned by
 * candidate/operation membership — only an explicit 'exited' signal removes
 * it (see recordSupervisorSignal()).
 *
 * Below all of them sits Tier 4 (`ProcessActivityProbe`, backed by
 * WindowActivityStatusService): process-existence + session-transcript
 * evidence for windows no event-driven source covers — a hand-launched agent
 * pane with neither a supervisor nor the Claude Code hooks wired. It is
 * consulted from inside collect()'s per-key ladder, after Tier 0/1/2 have all
 * declined to decide, which is what structurally guarantees that a Tier 4
 * 'working' can never re-light a key a higher tier just called idle. Its
 * snapshot is refreshed in the background (PROCESS_PROBE_REFRESH_MS) rather
 * than awaited on the tick path.
 */
export class AgentActivityMonitor {
  private state = new Map<string, AgentActivityEntry>();
  // Debounce history for manual candidates not yet confirmed running — see
  // START_CONFIRM_ADVANCES / START_WINDOW_TICKS. Cleared per-key once
  // idle/gone; while confirmed as manual the continuation shortcut skips it
  // (it goes stale but harmless, and any restart resets it to a fresh window
  // via the idle path).
  private activityHistory = new Map<string, ActivityHistory>();
  // Tier 1 event-driven state, keyed the same as activityHistory/state. Set by
  // recordHookSignal() from Claude Code UserPromptSubmit/Stop hooks; consumed
  // by collect() to bypass the Tier 2 sliding-window heuristic entirely for
  // keys with a live hook signal — see the class doc comment.
  private hookStates = new Map<string, HookState>();
  // Tier 0 event-driven state, set by recordSupervisorSignal() from
  // SupervisorRegistry 'activity'/'child_exit'/'disconnected' events (a
  // `tui-supervisor` process wrapping the child directly). Deliberately kept
  // in its own Map rather than sharing hookStates: a supervisor connection
  // has an explicit, unambiguous lifecycle (child_exit / WS disconnect both
  // fire deterministically), unlike the hook path's crash-failsafe dance of
  // inferring exit from a foreground-command fallback to a bare shell — so
  // Tier 0 needs no such fallback and bypasses Tier 1/2 entirely for its keys.
  private supervisorStates = new Map<string, SupervisorState>();
  // Mux-native agent state (e.g. pane.agent_status_changed events).
  // Wired into the collect() ladder as Tier 0 mux — below supervisor, above
  // Tier 1 hooks. Keyed by windowKey(serverName, target).
  private muxStates = new Map<string, { status: MuxAgentStatus; at: number; serverName: string; target: string; decidedBy?: string; lastWorkingAt?: number }>();
  // Tier 4 cache: last snapshot of the process/transcript probe, keyed the same
  // as every other tier. Refreshed in the background (see refreshProcessProbe)
  // so collect() never awaits the probe's ps/tmux walk.
  private processStates = new Map<string, ProcessActivityProbeEntry>();
  private windowIdByKey = new Map<string, number>();
  // Screen-check cache, keyed the same as every other tier. Bounds the
  // `capture-pane` cost of the title-confirmation path (see screenVerdict) and
  // carries the failure bookkeeping the unknown-hold reads. Pruned alongside
  // the other per-candidate maps in collect().
  private screenChecks = new Map<string, ScreenCheckState>();
  // Completions already announced, keyed the same way: key → the `completedAt`
  // whose `completed` transition was emitted. Purely a dedupe memo (the probe
  // keeps reporting the same `completedAt` until the session moves on), not a
  // state machine.
  private emittedCompletions = new Map<string, number>();
  // Windows-table candidate keys seen on the previous tick, used to tell
  // "this key stopped running" apart from "this window no longer exists"
  // (reason 'deleted') — including for keys that were already idle, whose
  // disappearance emits no transition of its own.
  private previousCandidateKeys = new Map<string, number>();
  private readonly renamed = new RenamedTargets();
  // Candidate keys whose tmux window was found alive on the previous tick. A
  // key leaving this set while its `windows` row survives is a window
  // disappearance, announced once (see collect()'s `window === null` branch).
  private previousLiveKeys = new Set<string>();
  // Recently-registered execution runs: key → the run's taskId, kept briefly
  // after the run ends so a completion synthesized from the probe (a turn that
  // started and finished between ticks) is still attributed to the operation
  // instead of being announced as a hand-launched agent — which would make the
  // frontend raise an "agent finished" notification on top of the task's own.
  private recentOperationMeta = new Map<string, { taskId: number; at: number }>();
  // Last refresh *attempt* (rate-limits retries) and last *success* (the only
  // one Tier 4 freshness is judged on — see PROCESS_PROBE_MAX_AGE_MS).
  private processProbeAt = 0;
  private processProbeOkAt = 0;
  private processProbeInflight = false;
  // Keys whose Tier 4 answer is disarmed until the probe observes them
  // non-working at least once. Armed when a key stops being an operation run:
  // the cached snapshot still shows that run's own `working`, and letting it
  // through would silently convert the operation entry into a manual one —
  // a source-only change emitTransitions() does not emit, swallowing the
  // run's `running: false` transition entirely.
  private processDisarmedKeys = new Set<string>();
  // Diagnostics only (GET /api/debug/activity): last tick's per-key attribution
  // and the last transition announced per key. Neither is read by collect().
  private decisions = new Map<string, ActivityDecision>();
  private lastTransitions = new Map<string, { running: boolean; reason?: AgentActivityStopReason; at: number }>();
  private tickCounter = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  // A hook signal arrived while a tick was running (that tick would not see it); run once more after it.
  private rerunAfterTick = false;

  private hookMatchedBy = new Map<string, 'muxPaneRef' | 'windowSpec'>();

  private sessionUpdates = new Map<string, SessionUpdate>();
  private pendingClaudeHooks = new Map<string, { timestamp: string; sessionId: string; expiresAt: number }>();

  // Last MuxDriverUnavailableError reason logged per server, so a server whose driver is
  // unavailable is reported once (and again only if the reason changes) instead of every tick.
  private unavailableDriverReasons = new Map<string, string>();

  // Since when a window's mux could not be listed (while its server's other mux could); see MUX_UNAVAILABLE_HOLD_MS.
  private muxUnavailableSince = new Map<string, number>();

  constructor(
    private executeTaskUseCase: ExecuteTaskUseCase,
    private windowRepo: IWindowRepository,
    private muxDriverRegistry: MuxDriverRegistry,
    private serverRepo: IServerRepository,
    private notificationBus: NotificationBus,
    private processProbe?: ProcessActivityProbe,
    private onActivityDetected?: (serverName: string, target: string) => void,
    private paneHandleResolver?: PaneHandleResolver,
    private onSessionIdUpdated?: (serverName: string, target: string, windowId: number, from: string | null, to: string, event: AgentHookSignal['event']) => void,
    private taskRepo?: Pick<ITaskRepository, 'findById'>,
    /** An agent window whose pane fell back to a bare shell: the agent is gone, so a question it had open is not waiting on anyone. */
    private onAgentExitedToShell?: (windowId: number, observedAt: number) => void,
    /**
     * The chat conversations open in a CLI window. What their windows record of the CLI's conversation is written only from a
     * session start whose pane is known, on every host.
     */
    private cliHooks?: CliConversationHooks,
  ) {}

  start(): void {
    if (this.timer) return;
    // Prime state immediately so GET /api/agent-activity is not empty for the first interval.
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, POLL_INTERVAL_MS);
  }

  stop(): void {
    this.cliHooks?.stop();
    this.pendingClaudeHooks.clear();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  snapshot(): AgentActivityEntry[] {
    return [...this.state.values()];
  }

  /**
   * Read-only diagnostic view of the last tick: one entry per key the ladder
   * considered (operation runs, `windows` candidates and pure-supervised keys),
   * carrying which rung decided it and the raw material each event-driven
   * source last provided. Computed entirely from already-collected state — it
   * neither ticks nor probes, so calling it has no effect on detection.
   *
   * Supervisor connection facts (pid/ready/frames) deliberately do NOT come
   * from here: this class does not import SupervisorRegistry (see
   * recordSupervisorSignal). The route-level aggregator joins them by key.
   */
  diagnostics(): ActivityDiagnosticEntry[] {
    const probeAge = this.processProbeOkAt === 0 ? null : Date.now() - this.processProbeOkAt;
    return [...this.decisions.entries()].map(([key, decision]) => {
      const hook = this.hookStates.get(key);
      const probe = this.processStates.get(key);
      const mux = this.muxStates.get(key);
      return {
        serverName: decision.serverName,
        target: decision.target,
        taskId: decision.taskId,
        state: decision.state,
        decidedBy: decision.decidedBy,
        evidenceAt: decision.evidenceAt,
        refinedBy: decision.refinedBy,
        heldForStopHook: decision.heldForStopHook,
        hook: hook ? { lastSignalAt: hook.at, lastEvent: hook.status === 'running' ? 'start' as const : 'stop' as const, matchedBy: this.hookMatchedBy.get(key) } : undefined,
        mux: mux ? { status: mux.status, decidedBy: mux.decidedBy, at: mux.at } : undefined,
        sessionUpdate: this.sessionUpdates.get(key),
        probe: probe
          ? {
            status: probe.status,
            tailState: probe.tailState,
            lastEntryTimestampMs: probe.lastEntryTimestampMs,
            completedAt: probe.completedAt,
            interruptedAt: probe.interruptedAt,
            snapshotAgeMs: probeAge,
          }
          : undefined,
        lastTransition: this.lastTransitions.get(key),
      };
    });
  }

  isKeyWorking(serverName: string, target: string): boolean {
    const key = windowKey(serverName, target);
    const decision = this.decisions.get(key);
    return decision?.state === 'working';
  }

  /**
   * Record a Tier 1 hook signal against every manual agent window it
   * identifies (normally exactly one), then tick immediately so the UI
   * reflects the transition without waiting for the next poll interval.
   * Matching is against the `windows` table only — a signal naming no known
   * window (e.g. a stale/removed window, or a non-agent pane) is silently
   * dropped.
   */
  recordHookSignal(signal: AgentHookSignal): void {
    const status: HookState['status'] = signal.event === 'start' ? 'running' : 'idle';
    const at = Date.now();

    if (signal.muxPaneRef && this.paneHandleResolver) {
      if (signal.event === 'session' && signal.claudeConfigDir && signal.sessionId && signal.hookTimestamp && signal.claudeConfigDirExplicit !== undefined) {
        if (this.recordClaudeSessionHook(signal.serverName, signal.muxPaneRef, signal.sessionId, signal.claudeConfigDir, signal.hookTimestamp, signal.claudeConfigDirExplicit, signal.claudePid, () => this.recordHookSignal({ ...signal, muxPaneRef: undefined, claudeConfigDir: undefined, claudeConfigDirExplicit: undefined, hookTimestamp: undefined }))) return;
      }
      const resolved = this.paneHandleResolver.getCached(signal.serverName, asPaneHandle(signal.muxPaneRef));
      if (resolved) {
        this.recordResolvedHookSignal(signal.serverName, resolved.tmuxTarget, signal.event, signal.sessionId, signal.claudeConfigDir, resolved.ordinal, signal.claudeConfigDirExplicit, { pane: signal.muxPaneRef, timestamp: signal.hookTimestamp, claudePid: signal.claudePid });
        return;
      }
      if (resolved === undefined) this.paneHandleResolver.warm(signal.serverName, signal.muxPaneRef);
    }

    for (const w of this.windowRepo.findAll()) {
      if (w.sleeping) continue;
      if (w.serverName !== signal.serverName) continue;

      const { sessionName, windowSpec } = parseWindowTarget(w.tmuxTarget);
      if (sessionName !== signal.sessionName) continue;
      if (!windowSpecMatches(windowSpec, signal.windowIndex, signal.windowName)) continue;

      const paneIndex = extractPaneIndex(windowSpec, signal.windowIndex, signal.windowName);
      if (paneIndex !== null && !hasPaneNumber({ index: signal.paneIndex }, paneIndex)) continue;

      // Kept for any window: a `claude` typed into a plain one reports itself too.
      if (signal.event === 'session' && signal.sessionId && signal.claudeConfigDir && signal.muxPaneRef) {
        this.reportClaude(w.id, signal.sessionId, signal.claudeConfigDir, { pane: signal.muxPaneRef, timestamp: signal.hookTimestamp, claudePid: signal.claudePid });
      }
      if (!isAgentWindow(w)) continue;

      // Matched by names, which do not say which pane spoke: a conversation's window takes nothing from that.
      if (!this.cliHooks?.holds(w.id)) this.updateAgentSessionId(w, signal.sessionId, signal.event);
      if (signal.event === 'session') continue;

      const key = windowKey(w.serverName, w.tmuxTarget);
      this.hookStates.set(key, { status, at });
      this.hookMatchedBy.set(key, 'windowSpec');
    }

    this.requestTick();
  }

  /**
   * Tells `onAgentExitedToShell` about every agent window whose live panes are all bare shells. An agent that dies (kill, OOM,
   * a dropped connection) fires no Stop hook, and the pane it leaves behind is the only evidence. Independent of the tier that
   * decides the window's activity: a window whose server could not be listed (no live window) says nothing. `observedAt` is the
   * hub's time just before the panes were listed: the report is about that moment, so the receiver must not close a question that
   * opened after it.
   */
  private reportAgentsExitedToShell(candidates: AgentWindow[], sessionsByServer: Map<string, TmuxSession[]>, observedAt: number): void {
    if (!this.onAgentExitedToShell) return;
    for (const w of candidates) {
      const live = findLiveWindow(sessionsByServer.get(w.serverName) ?? [], w.tmuxTarget, w.muxRef);
      if (!live) continue;
      const { windowSpec } = parseWindowTarget(w.tmuxTarget);
      if (!hasNonShellForegroundPane(live.panes, extractPaneIndex(windowSpec, live.index, live.name))) this.onAgentExitedToShell(w.id, observedAt);
    }
  }

  /** Hold early SessionStart events until the window is registered; ignore older deliveries. */
  recordClaudeSessionHook(serverName: string, paneHandle: string, sessionId: string, configDir: string, timestamp: string, explicit: boolean, claudePid?: number, onUnresolved?: () => void): boolean {
    // A conversation's window is written from here alone, on every host; what follows is for the other windows.
    this.cliHooks?.offer({ serverName, paneHandle, sessionId, configDir, timestamp, explicit });
    if (!this.paneHandleResolver || this.serverRepo.findByName(serverName)?.type !== 'local' || process.platform === 'win32') return false;
    const key = `${serverName}::${paneHandle}`;
    const previous = this.pendingClaudeHooks.get(key);
    if (previous && BigInt(timestamp) <= BigInt(previous.timestamp)) return true;
    const pending = { timestamp, sessionId, expiresAt: Date.now() + 15_000 };
    this.pendingClaudeHooks.set(key, pending);
    setTimeout(() => {
      if (this.pendingClaudeHooks.get(key) === pending) this.pendingClaudeHooks.delete(key);
    }, 60_000).unref();
    const resolve = async (): Promise<void> => {
      if (this.pendingClaudeHooks.get(key) !== pending) return;
      try {
        this.paneHandleResolver!.invalidatePane(serverName, paneHandle);
        const result = await this.paneHandleResolver!.resolveWindowByPaneHandle(serverName, asPaneHandle(paneHandle));
        if (this.pendingClaudeHooks.get(key) !== pending) return;
        if (result) {
          this.recordResolvedHookSignal(serverName, result.tmuxTarget, 'session', sessionId, configDir, result.ordinal, explicit, { pane: paneHandle, timestamp, claudePid });
          return;
        }
      } catch (err) {
        console.warn('[agent-activity] pane resolution failed:', err);
      }
      if (Date.now() < pending.expiresAt) setTimeout(() => { void resolve(); }, 2_000).unref();
      else if (this.pendingClaudeHooks.get(key) === pending) {
        this.pendingClaudeHooks.delete(key);
        console.warn(`[agent-activity] could not resolve pane ${paneHandle} on ${serverName}; falling back to window matching`);
        onUnresolved?.();
      }
    };
    void resolve();
    return true;
  }

  /**
   * Record a Tier 1 hook signal for a window the caller already resolved
   * (by mux pane handle), then tick immediately.
   */
  recordResolvedHookSignal(serverName: string, tmuxTarget: string, event: AgentHookSignal['event'], sessionId?: string, claudeConfigDir?: string, paneOrdinal?: number, claudeConfigDirExplicit?: boolean, hook?: HookPane): void {
    if (event === 'session' && sessionId && claudeConfigDir && hook) {
      const reported = this.windowRepo.findAll().find((w) => w.serverName === serverName && isSameWindowTarget(w.tmuxTarget, tmuxTarget));
      if (reported) this.reportClaude(reported.id, sessionId, claudeConfigDir, hook);
    }
    if (sessionId) {
      const target = this.windowRepo.findAll().find(
        (w): w is AgentWindow => w.serverName === serverName && isSameWindowTarget(w.tmuxTarget, tmuxTarget) && isAgentWindow(w),
      );
      if (target && !target.sleeping && !this.cliHooks?.holds(target.id)) {
        if (event === 'session' && claudeConfigDir && claudeConfigDirExplicit !== undefined && this.serverRepo.findByName(serverName)?.type === 'local' && process.platform !== 'win32') {
          this.recordClaudeSession(target, paneOrdinal ?? null, sessionId, claudeConfigDir, claudeConfigDirExplicit);
        } else if (paneOrdinal === undefined || paneOrdinal === 1) this.updateAgentSessionId(target, sessionId, event);
      }
    }
    if (event === 'session') return;
    const key = windowKey(serverName, tmuxTarget);
    this.hookStates.set(key, { status: event === 'start' ? 'running' : 'idle', at: Date.now() });
    this.hookMatchedBy.set(key, 'muxPaneRef');
    this.requestTick();
  }

  /** What moving a window's conversation into a chat rests on: by pane, and timed, so that a late one does not win. */
  private reportClaude(windowId: number, sessionId: string, configDir: string, { pane, timestamp, claudePid }: HookPane): void {
    const atMs = timestamp ? Number(BigInt(timestamp) / 1_000_000n) : Date.now();
    this.windowRepo.recordClaudeReport(windowId, { pane, sessionId, configDir, atMs, pid: claudePid });
  }

  private recordClaudeSession(w: AgentWindow, paneOrdinal: number | null, sessionId: string, configDir: string, explicit: boolean): void {
    this.windowRepo.updateClaudeSessionByPane(w.serverName, w.tmuxTarget, paneOrdinal, sessionId, configDir, explicit);
    if ((paneOrdinal === null || paneOrdinal === 1) && w.agentSessionId !== sessionId) {
      this.sessionUpdates.set(windowKey(w.serverName, w.tmuxTarget), { from: w.agentSessionId, to: sessionId, at: Date.now(), event: 'session' });
      this.onSessionIdUpdated?.(w.serverName, w.tmuxTarget, w.id, w.agentSessionId, sessionId, 'session');
    }
  }

  /** Persist a changed Claude Code session id on an agent window so a respawn `--resume`s the live session. */
  private updateAgentSessionId(w: AgentWindow, sessionId: string | undefined, event: AgentHookSignal['event']): void {
    if (!sessionId || w.agentSessionId === sessionId) return;
    if (event !== 'session' && w.claudeConfigDir) return;
    this.windowRepo.updateAgentSessionIdByWindow(w.serverName, w.tmuxTarget, sessionId);
    this.sessionUpdates.set(windowKey(w.serverName, w.tmuxTarget), { from: w.agentSessionId, to: sessionId, at: Date.now(), event });
    this.onSessionIdUpdated?.(w.serverName, w.tmuxTarget, w.id, w.agentSessionId, sessionId, event);
  }

  /** A supervisor registered under `target`: that is the name it will report from here on. */
  recordSupervisorStart(serverName: string, target: string): void {
    this.renamed.startedAs(serverName, target);
  }

  /**
   * A registered window was renamed: everything known about it moves to its new key, so it goes on running (or idle)
   * without a stop or a deletion being announced.
   */
  recordRename(serverName: string, from: string, to: string): void {
    this.renamed.record(serverName, from, to);
    const oldKey = windowKey(serverName, from);
    const newKey = windowKey(serverName, to);
    if (oldKey === newKey) return;
    const move = <T>(map: Map<string, T>, change: (value: T) => T = (value) => value): void => {
      const value = map.get(oldKey);
      if (value === undefined) return;
      map.delete(oldKey);
      map.set(newKey, change(value));
    };
    move(this.state, (entry) => ({ ...entry, target: to }));
    move(this.supervisorStates, (entry) => ({ ...entry, target: to }));
    move(this.processStates, (entry) => ({ ...entry, target: to }));
    move(this.activityHistory);
    move(this.hookStates);
    move(this.hookMatchedBy);
    move(this.windowIdByKey);
    move(this.emittedCompletions);
    move(this.recentOperationMeta);
    if (this.previousLiveKeys.delete(oldKey)) this.previousLiveKeys.add(newKey);
  }

  /**
   * Record a Tier 0 supervisor signal for a `${serverName}::${target}` key,
   * then tick immediately so the UI reflects the transition without waiting
   * for the next poll interval. Unlike recordHookSignal, this is not matched
   * against the `windows` table here — the caller (SupervisorRegistry event)
   * already identifies the exact server/target pair, and collect() consults
   * this state both for candidates it enumerated from `windowRepo.findAll()`
   * (refining their coarse status) and, when no `windows` row or operation
   * run covers the key at all, as the sole source for a "pure supervised"
   * entry — see collect(). `taskId`/`label` (this connection's own metadata,
   * not looked up from `windows`) are what that pure-supervised entry uses;
   * AgentActivityMonitor deliberately does not import SupervisorRegistry, so
   * the caller (buildServer.ts) passes them through from the registry event.
   *
   * `'exited'` (from a `child_exit` or registry `disconnected` event) simply
   * removes the key, releasing it back to Tier 1/2 — a disconnect is not
   * itself proof the agent stopped (e.g. a supervisor process restart), so
   * falling back to the heuristic rather than asserting idle is the
   * conservative choice. This is also the *only* way a supervisorStates entry
   * is ever removed — see collect(), which no longer prunes it by candidate
   * membership: a supervisor connection with no `windows` row is exactly the
   * case this signal exists to surface, so candidate absence must not erase it.
   */
  recordSupervisorSignal(
    serverName: string,
    target: string,
    state: 'active' | 'idle' | 'exited',
    taskId: number | null = null,
    label: string | null = null,
    agentStatus?: 'working' | 'blocked',
  ): void {
    // A window renamed after its supervisor started is still reported under its first name.
    if (!this.windowIdByKey.has(windowKey(serverName, target))) target = this.renamed.currentOf(serverName, target);
    const key = windowKey(serverName, target);
    if (state === 'exited') {
      this.supervisorStates.delete(key);
    } else {
      this.supervisorStates.set(key, {
        status: state === 'active' ? 'running' : 'idle',
        at: Date.now(),
        serverName,
        target,
        taskId,
        label,
        agentStatus: state === 'active' ? agentStatus : undefined,
      });
    }
    this.requestTick();
  }

  /**
   * Record a mux-native agent state signal (e.g. `pane.agent_status_changed`).
   * Wired into the `collect()` ladder as Tier 0 mux — below supervisor, above
   * Tier 1 hooks. `done` is treated as an explicit completion (the key is
   * removed from `muxStates` so lower tiers can take over). `unknown` is
   * stored but skipped during tier evaluation (lower tiers decide).
   * `detail.decidedBy` is the mux's own rule name, kept for diagnostics only.
   */
  recordMuxSignal(
    serverName: string,
    target: string,
    status: MuxAgentStatus,
    detail?: { decidedBy?: string },
  ): void {
    const key = windowKey(serverName, target);
    const at = Date.now();
    // The latest working report is kept across later idle/blocked reports so a Stop hook can be
    // compared against it (see misaoStopHookCompleted).
    const lastWorkingAt = status === 'working' ? at : this.muxStates.get(key)?.lastWorkingAt;
    this.muxStates.set(key, { status, at, serverName, target, decidedBy: detail?.decidedBy, lastWorkingAt });
    // An idle held back for a Stop hook (see MISAO_STOP_HOOK_GRACE_MS) needs a tick when the grace ends.
    if (status === 'idle' && this.hookStates.get(key)?.status === 'running') {
      setTimeout(() => this.requestTick(), MISAO_STOP_HOOK_GRACE_MS + 50).unref();
    }
    this.requestTick();
  }

  private mapMuxStatus(raw: MuxAgentStatus): { state: ActivityDecidedState; reason?: AgentActivityStopReason } | null {
    switch (raw) {
      case 'working': return { state: 'working' };
      case 'blocked': return { state: 'blocked' };
      case 'idle': return { state: 'idle' };
      case 'done': return { state: 'idle', reason: 'completed' };
      case 'unknown': return null;
      default: return null;
    }
  }

  /**
   * A misao window's `idle` is a completion only when the Claude Stop hook confirms it: the
   * window's latest hook is a stop that arrived after the mux's latest working report. A start
   * hook with no Stop yet, or a working report after the Stop, leaves the idle a plain idle.
   */
  private misaoStopHookCompleted(
    mux: { status: MuxAgentStatus; lastWorkingAt?: number },
    hook: HookState | undefined,
  ): boolean {
    if (mux.status !== 'idle' || !hook || hook.status !== 'idle') return false;
    return mux.lastWorkingAt === undefined || hook.at > mux.lastWorkingAt;
  }

  private mergeMuxDecisions(decisions: Map<string, ActivityDecision>): void {
    for (const [key, mux] of this.muxStates) {
      if (decisions.has(key)) continue;
      const mapped = this.mapMuxStatus(mux.status);
      decisions.set(key, {
        serverName: mux.serverName,
        target: mux.target,
        decidedBy: 'tier0_mux',
        state: mapped?.state ?? 'none',
        evidenceAt: mux.at,
      });
    }
  }

  async tick(): Promise<void> {
    // Guard against overlapping ticks when tmux calls run longer than the interval.
    if (this.ticking) return;
    this.ticking = true;
    try {
      const { next, reasons, deletedKeys, decisions } = await this.collect();
      this.emitTransitions(next, reasons, deletedKeys);
      this.state = next;
      this.decisions = decisions;
    } catch (err) {
      // Callers fire-and-forget tick(); swallow here so a failing tick can
      // never surface as an unhandled rejection and crash the process.
      console.error('[agent-activity] tick failed:', err instanceof Error ? err.message : err);
    } finally {
      this.ticking = false;
      if (this.rerunAfterTick) {
        this.rerunAfterTick = false;
        void this.tick();
      }
    }
  }

  /** Like `tick()`, but a call that lands while a tick is in flight is re-run afterwards instead of being dropped. */
  private requestTick(): void {
    if (this.ticking) this.rerunAfterTick = true;
    else void this.tick();
  }

  /**
   * Refresh the Tier 4 cache when the last *attempt* is older than
   * PROCESS_PROBE_REFRESH_MS (the attempt clock advances on failure too, so a
   * persistently failing probe is retried at the same rate rather than on
   * every tick; its staleness is handled by PROCESS_PROBE_MAX_AGE_MS, which is
   * measured from the last success).
   * Deliberately not awaited by collect(): the probe's ps/tmux walk is far too
   * slow to sit on the 5s tick path, and Tier 4 is the lowest-priority source,
   * so serving a ≤15s-old answer while the next one is computed is exactly the
   * intended accuracy/cost tradeoff.
   */
  private kickProcessProbeRefresh(): void {
    if (!this.processProbe) return;
    if (this.processProbeInflight) return;
    if (Date.now() - this.processProbeAt < PROCESS_PROBE_REFRESH_MS) return;
    this.processProbeInflight = true;
    void this.processProbe.list()
      .then((entries) => {
        const map = new Map<string, ProcessActivityProbeEntry>();
        for (const e of entries) map.set(windowKey(e.serverName, e.target), e);
        this.processStates = map;
        this.processProbeOkAt = Date.now();
        // This snapshot was taken after the disarm, so a non-working answer in
        // it is proof the ex-operation key really stopped — re-arm Tier 4.
        for (const key of [...this.processDisarmedKeys]) {
          if (map.get(key)?.status !== 'working') this.processDisarmedKeys.delete(key);
        }
        // Forget completion memos for keys the probe no longer covers, so the
        // map cannot grow without bound.
        for (const key of [...this.emittedCompletions.keys()]) {
          if (!map.has(key)) this.emittedCompletions.delete(key);
        }
      })
      .catch((err) => {
        // Keep the previous snapshot rather than blanking it: a failed probe is
        // "no fresh answer", not "nothing is running".
        console.error('[agent-activity] process probe failed:', err instanceof Error ? err.message : err);
      })
      .finally(() => {
        this.processProbeAt = Date.now();
        this.processProbeInflight = false;
      });
  }

  /**
   * Whether Tier 4 may speak for this key: the last successful probe must be
   * recent enough (a stuck/failing probe must not keep a stopped agent lit),
   * and the key must not be disarmed by a just-ended operation run.
   */
  private isProcessProbeUsableFor(key: string): boolean {
    if (this.processProbeOkAt === 0) return false;
    if (Date.now() - this.processProbeOkAt > PROCESS_PROBE_MAX_AGE_MS) return false;
    return !this.processDisarmedKeys.has(key);
  }

  /**
   * Build this tick's running set, together with the reason each key that could
   * have been running is not. Reasons are recorded at the exact ladder rung that
   * decided "not running" — that is the only place the material for the decision
   * exists — and are consumed by emitTransitions(), which reads them only for
   * keys that actually stopped (a reason recorded for a key some lower rung then
   * lights is simply never read).
   */
  private async collect(): Promise<CollectResult> {
    this.tickCounter++;
    this.kickProcessProbeRefresh();
    // Only `done` entries this tick has seen expire below: one recorded while
    // the tick is awaiting has not been evaluated yet.
    const muxStatesAtStart = new Set(this.muxStates.values());
    const allWindows = this.windowRepo.findAll();
    this.windowIdByKey.clear();
    const windowByKey = new Map<string, Window>();
    for (const w of allWindows) {
      const key = windowKey(w.serverName, w.tmuxTarget);
      this.windowIdByKey.set(key, w.id);
      windowByKey.set(key, w);
    }
    const next = new Map<string, AgentActivityEntry>();
    const reasons = new Map<string, AgentActivityStopReason>();
    const deletedKeys: DeletedKeys = new Map();
    const decisions = new Map<string, ActivityDecision>();
    /** Diagnostics bookkeeping — deliberately never read back by this method. */
    const decide = (
      key: string,
      serverName: string,
      target: string,
      decidedBy: ActivityDecidedBy,
      state: ActivityDecidedState,
      taskId?: number,
      evidenceAt?: number,
      refinedBy?: ActivityRefinedBy,
    ): void => {
      decisions.set(key, { serverName, target, decidedBy, state, taskId, evidenceAt, refinedBy });
    };
    // Candidate keys a Tier 0 supervisor reported idle on this tick, mapped to
    // the `windows` row and the entry they would publish if the Tier 2 blocked
    // refinement finds their pane waiting on the user — see
    // refineTier0IdleKeys(), which runs after the candidate loop. Until then
    // they stay idle exactly as the Tier 0 rung recorded them.
    const tier0IdlePending = new Map<string, { window: AgentWindow; entry: AgentActivityEntry }>();
    // Candidate keys whose tmux window was actually found this tick; becomes
    // previousLiveKeys at the end, so a window disappearing is detectable as an
    // edge rather than as a level (see the `window === null` branch).
    const liveKeys = new Set<string>();

    // 1. Operation runs: being registered means running — unless a Tier 0
    // supervisor signal exists for the key, in which case the supervisor's
    // finer-grained state overrides the coarse "registered = running"
    // assumption (source becomes 'supervised'; taskId stays operation-derived).
    // A supervised worker that reported 'idle' (e.g. sitting in waiting_input
    // between turns) is correctly shown idle even while its operation run is
    // still registered. Operation keys are excluded from `candidates` below,
    // so this is the only place Tier 0 can apply to them.
    const running = this.executeTaskUseCase.getRunning();
    const operationKeys = new Set<string>();
    for (const executions of Object.values(running)) {
      for (const execution of executions) {
        // The run keeps the target it started with; its window may have been renamed since.
        const e = windowByKey.has(windowKey(execution.serverName, execution.target)) ? execution
          : { ...execution, target: allWindows.find((w) => w.taskId === execution.taskId && w.isPrimary && w.serverName === execution.serverName)?.tmuxTarget ?? execution.target };
        const key = windowKey(e.serverName, e.target);
        operationKeys.add(key);
        this.recentOperationMeta.set(key, { taskId: e.taskId, at: Date.now() });
        const supervisor = this.supervisorStates.get(key);
        if (supervisor?.status === 'idle') {
          // supervised-idle → not running. An explicit active→idle report from
          // the supervisor is the strongest completion evidence there is.
          reasons.set(key, 'completed');
          decide(key, e.serverName, e.target, 'tier0_supervisor', 'idle', e.taskId, supervisor.at);
          continue;
        }
        // Tier 0 mux fallback for operations without a supervisor.
        const mux = !supervisor ? this.muxStates.get(key) : undefined;
        const muxMapped = mux ? this.mapMuxStatus(mux.status) : null;
        if (!supervisor && muxMapped?.state === 'idle') {
          if (muxMapped.reason) reasons.set(key, muxMapped.reason);
          decide(key, e.serverName, e.target, 'tier0_mux', 'idle', e.taskId, mux!.at);
          continue;
        }
        const decidedBy: ActivityDecidedBy = supervisor ? 'tier0_supervisor' : (muxMapped ? 'tier0_mux' : 'none');
        const effectiveStatus: 'working' | 'blocked' | undefined =
          supervisor?.agentStatus === 'blocked' ? 'blocked'
          : muxMapped?.state === 'blocked' ? 'blocked'
          : supervisor?.agentStatus ?? (muxMapped?.state === 'working' ? 'working' : undefined);
        decide(
          key,
          e.serverName,
          e.target,
          decidedBy,
          effectiveStatus === 'blocked' ? 'blocked' : 'working',
          e.taskId,
          supervisor?.at ?? mux?.at,
        );
        next.set(key, {
          serverName: e.serverName,
          target: e.target,
          running: true,
          source: supervisor ? 'supervised' : 'operation',
          operation: true,
          taskId: e.taskId,
          status: effectiveStatus,
          windowId: this.windowIdByKey.get(key),
        });
      }
    }

    // A mux state belongs to a registered window or a running execution; once neither exists nothing
    // reports that key again, so its last state would otherwise linger as a phantom tier0_mux row.
    for (const key of [...this.muxStates.keys()]) {
      if (!this.windowIdByKey.has(key) && !operationKeys.has(key)) this.muxStates.delete(key);
    }

    // Keys that were operation runs on the previous tick and are not anymore:
    // disarm Tier 4 for them until the probe re-observes them (see
    // processDisarmedKeys). Without this, a cached `working` from the run that
    // just ended re-lights the key as a manual entry and the operation's
    // `running: false` transition is never emitted.
    for (const [key, entry] of this.state) {
      if (entry.operation && !operationKeys.has(key)) this.processDisarmedKeys.add(key);
    }

    // 2. Manual agent windows not already covered by an operation run.
    // Filtered on operationKeys (not `next`): a supervised-idle operation key
    // is absent from `next` but must still not fall through to the manual
    // hook/heuristic path — its state is owned by the operation+Tier 0 logic
    // above.
    const allAgentWindows = allWindows.filter((w): w is AgentWindow => isAgentWindow(w) && !w.sleeping);

    // Dedup: same server + same window (pane suffix stripped) → keep taskId row.
    // Multiple DB rows can point at the same tmux window (project-owned vs task-owned).
    const windowMap = new Map<string, AgentWindow>();
    for (const w of allAgentWindows) {
      const wk = windowKey(w.serverName, w.tmuxTarget);
      const existing = windowMap.get(wk);
      if (!existing || (w.taskId != null && existing.taskId == null)) {
        windowMap.set(wk, w);
      }
    }
    const candidates = [...windowMap.values()]
      .filter((w) => !operationKeys.has(windowKey(w.serverName, w.tmuxTarget)));

    // Drop debounce history and hook state for keys no longer among this
    // tick's candidates (window removed/retyped) so the Maps cannot grow
    // without bound.
    const candidateKeys = new Map(candidates.map((w) => [windowKey(w.serverName, w.tmuxTarget), w.id]));
    const registeredIds = new Set(allWindows.map((w) => w.id));
    // A sleeping window is no candidate, but its row can still be deleted: it stays tracked until then.
    const trackedKeys = new Map(candidateKeys);
    for (const w of allWindows) {
      const key = windowKey(w.serverName, w.tmuxTarget);
      if (w.sleeping && isAgentWindow(w) && !trackedKeys.has(key)) trackedKeys.set(key, w.id);
    }
    // Keys whose `windows` row vanished since the previous tick (window deleted
    // in the UI, or its tmux window destroyed and the row cleaned up). These
    // never reach the ladder below, so their reason has to be recorded here —
    // and it is recorded even for keys that were already idle, because
    // emitTransitions() announces those too (a finished row for a deleted
    // window must disappear immediately, and that is the only signal that can
    // carry it).
    for (const [key, windowId] of this.previousCandidateKeys) {
      if (candidateKeys.has(key) || operationKeys.has(key)) continue;
      // The row is still there: the window was renamed (its key changed) or put to sleep, not deleted.
      const removed = !registeredIds.has(windowId);
      if (removed) reasons.set(key, 'deleted');
      deletedKeys.set(key, { windowId, announce: removed });
    }
    this.previousCandidateKeys = trackedKeys;
    for (const key of this.activityHistory.keys()) {
      if (!candidateKeys.has(key)) this.activityHistory.delete(key);
    }
    for (const key of this.hookStates.keys()) {
      if (!candidateKeys.has(key)) this.hookStates.delete(key);
    }
    for (const key of this.hookMatchedBy.keys()) {
      if (!candidateKeys.has(key)) this.hookMatchedBy.delete(key);
    }
    for (const key of this.muxUnavailableSince.keys()) {
      if (!candidateKeys.has(key)) this.muxUnavailableSince.delete(key);
    }
    for (const key of this.processDisarmedKeys) {
      if (!candidateKeys.has(key) && !operationKeys.has(key)) this.processDisarmedKeys.delete(key);
    }
    for (const key of this.screenChecks.keys()) {
      if (!candidateKeys.has(key) && !operationKeys.has(key)) this.screenChecks.delete(key);
    }
    for (const [key, meta] of this.recentOperationMeta) {
      if (Date.now() - meta.at > OPERATION_ATTRIBUTION_TTL_MS) this.recentOperationMeta.delete(key);
    }
    // Supervisor state is deliberately NOT pruned by candidate/operation
    // membership: a live supervisor connection with no `windows` row and no
    // operation run (e.g. a manually launched `azs claude` pane) is exactly
    // the case Tier 0 exists to surface, and losing candidate coverage must
    // not erase it. The only removal path is an explicit 'exited' signal via
    // recordSupervisorSignal — see its doc comment.

    // 3. Pure supervised keys: supervisorStates entries covered by neither an
    // operation run (step 1) nor a windows-table candidate (step 2, whose
    // per-key Tier 0 refine happens inside the loop below) — a supervisor
    // connection is itself sufficient proof an agent is present, so this is
    // the only place such a key becomes an entry.
    this.collectPureSupervisedEntries(operationKeys, candidateKeys, next, decisions);

    if (candidates.length === 0) {
      this.previousLiveKeys = liveKeys;
      this.mergeMuxDecisions(decisions);
      return { next, reasons, deletedKeys, decisions };
    }

    // Resolve each server once per tick, not once per candidate window.
    // Also include servers for operation-run entries (needed for post-check above).
    const servers = new Map<string, ServerConfig | null>();
    for (const entry of next.values()) {
      if (!servers.has(entry.serverName)) {
        servers.set(entry.serverName, this.serverRepo.findByName(entry.serverName));
      }
    }
    for (const w of candidates) {
      if (!servers.has(w.serverName)) {
        servers.set(w.serverName, this.serverRepo.findByName(w.serverName));
      }
    }

    // Filter candidates whose mux_ref.kind is a kind the server cannot host (stale rows).
    const filteredCandidates = candidates.filter((w) => {
      if (!w.muxRef) return true;
      const server = servers.get(w.serverName);
      if (!server) return true;
      if (!serverSupportsMux(server, w.muxRef.kind)) {
        const key = windowKey(w.serverName, w.tmuxTarget);
        reasons.set(key, 'offline');
        decide(key, w.serverName, w.tmuxTarget, 'none', 'offline', w.taskId ?? undefined);
        return false;
      }
      return true;
    });

    // One listWorkspaces call per server (not one per candidate/operation window),
    // queried in parallel so one slow/offline server cannot stretch the tick past
    // the poll interval.
    const sessionsByServer = new Map<string, LiveSession[]>();
    const observedAt = Date.now();
    // Servers whose listing *failed*, as opposed to legitimately returning no
    // sessions. Only the Tier 0 idle refinement reads this, to tell "this pane
    // is gone" apart from "this tick could not look" (see refinedStatusFor).
    const sessionErrors = new Set<string>();
    await Promise.all([...servers.entries()].map(async ([serverName, server]) => {
      if (!server) { sessionsByServer.set(serverName, []); return; }
      try {
        const driver = this.muxDriverRegistry.resolve(server);
        const { workspaces, unavailable } = await driver.listWorkspacesDetailed(server);
        sessionsByServer.set(serverName, workspacesToTmuxSessions(workspaces));
        // A mux that could not be listed leaves its windows unreadable this tick, not gone.
        for (const u of unavailable) {
          sessionErrors.add(kindSessionErrorKey(serverName, u.kind));
          const hasWindows = allWindows.some((w) => w.serverName === serverName && (w.muxRef?.kind ?? 'tmux') === u.kind);
          this.warnKindUnavailableOnChange(serverName, u.kind, u.reason, hasWindows);
        }
        if (unavailable.length === 0) this.unavailableDriverReasons.delete(serverName);
      } catch (err) {
        sessionsByServer.set(serverName, []);
        sessionErrors.add(serverName);
        this.warnDriverUnavailableOnChange(serverName, err);
      }
    }));

    // Warm the screen-verdict cache before the per-key ladder runs, so its
    // capture-pane calls happen in bounded parallel instead of one at a time.
    await this.prefetchScreenVerdicts(filteredCandidates, servers, sessionsByServer);

    // Post-check: operation-run entries whose supervisor didn't report blocked.
    // For claude workers, screen-check them now that sessions are available.
    for (const [key, entry] of next) {
      if (!entry.operation || entry.status === 'blocked') continue;
      const w = allAgentWindows.find((aw) => windowKey(aw.serverName, aw.tmuxTarget) === key);
      if (!w || w.workerType !== 'claude') continue;
      const server = servers.get(w.serverName) ?? this.serverRepo.findByName(w.serverName);
      if (!server) continue;
      const sessions = sessionsByServer.get(w.serverName) ?? [];
      const window = findLiveWindow(sessions, w.tmuxTarget, w.muxRef);
      if (!window) continue;
      const { windowSpec } = parseWindowTarget(w.tmuxTarget);
      const pi = extractPaneIndex(windowSpec, window.index, window.name);
      const blocked = isMisaoWindow(w)
        ? await this.isMisaoScreenBlocked(server, w, window, key)
        : await this.classifyCandidateState(server, w, window, pi, key) === 'blocked';
      if (blocked) {
        next.set(key, { ...entry, status: 'blocked' });
        // The *running* verdict still belongs to the rung recorded above (Tier 0
        // or the run registry); only the refined state changes here.
        const decision = decisions.get(key);
        if (decision) decisions.set(key, { ...decision, state: 'blocked' });
      }
    }

    this.reportAgentsExitedToShell(filteredCandidates, sessionsByServer, observedAt);

    const nowSec = Math.floor(Date.now() / 1000);
    for (const w of filteredCandidates) {
      const key = windowKey(w.serverName, w.tmuxTarget);

      // Tier 0: an event-driven supervisor signal for this key is
      // authoritative and bypasses both the hook (Tier 1) and heuristic
      // (Tier 2) paths entirely — no live-window/foreground check needed,
      // since the supervisor connection's own lifecycle (child_exit / WS
      // disconnect) already tracks whether the child is still alive.
      const supervisor = this.supervisorStates.get(key);
      if (supervisor) {
        if (supervisor.status === 'running') {
          let effectiveStatus = supervisor.agentStatus;
          // Supervisor reported running but not blocked — for claude, check
          // screen content as the supervisor's TitleStateTracker lacks claude
          // blocked detection (codex-only 'Action Required').
          if (w.workerType === 'claude' && effectiveStatus !== 'blocked') {
            const server = servers.get(w.serverName);
            if (server) {
              const sessions = sessionsByServer.get(w.serverName) ?? [];
              const window = findLiveWindow(sessions, w.tmuxTarget, w.muxRef);
              if (window) {
                const { windowSpec } = parseWindowTarget(w.tmuxTarget);
                const pi = extractPaneIndex(windowSpec, window.index, window.name);
                const classified = await this.classifyCandidateState(server, w, window, pi, key);
                if (classified === 'blocked') effectiveStatus = 'blocked';
              }
            }
          }
          decide(key, w.serverName, w.tmuxTarget, 'tier0_supervisor', effectiveStatus ?? 'working', w.taskId ?? undefined, supervisor.at);
          next.set(key, {
            serverName: w.serverName,
            target: w.tmuxTarget,
            running: true,
            source: 'supervised',
            operation: false,
            taskId: w.taskId ?? undefined,
            label: w.label ?? undefined,
            projectId: w.projectId ?? undefined,
            status: effectiveStatus,
            windowId: w.id,
          });
        } else {
          // The supervisor explicitly reported its child idle — an authoritative
          // completion (Tier 0), not a guess. One exception is queued below: the
          // supervisor reads the pane *title*, which claude keeps at its idle
          // glyph (`✳ `) while an AskUserQuestion selection is open, so this
          // "idle" may in fact be "waiting on the user".
          reasons.set(key, 'completed');
          decide(key, w.serverName, w.tmuxTarget, 'tier0_supervisor', 'idle', w.taskId ?? undefined, supervisor.at);
          tier0IdlePending.set(key, {
            window: w,
            entry: {
              serverName: w.serverName,
              target: w.tmuxTarget,
              running: true,
              source: 'supervised',
              operation: false,
              taskId: w.taskId ?? undefined,
              label: w.label ?? undefined,
              projectId: w.projectId ?? undefined,
              windowId: w.id,
            },
          });
        }
        continue;
      }

      // Tier 0 mux: native agent_status for this key. Authoritative
      // when no supervisor is present — event-driven
      // rather than polled. Bypasses Tier 1/2/3 but sits below a supervisor
      // (whose rules are AZITO-controlled).
      const muxState = this.muxStates.get(key);
      const shellBytes = muxState?.status === 'working' && muxState.decidedBy === 'bytes' && isMisaoWindow(w)
        && isFirstPaneKnownShell(findLiveWindow(sessionsByServer.get(w.serverName) ?? [], w.tmuxTarget, w.muxRef));
      if (muxState && !shellBytes) {
        const mapped = this.mapMuxStatus(muxState.status);
        if (mapped) {
          if (mapped.state === 'idle') {
            if (mapped.reason) reasons.set(key, mapped.reason);
            const muxServer = servers.get(w.serverName);
            // The Stop hook completion is recorded here and dropped again by the screen check
            // below when the pane turns out to be blocked, so blocked keeps priority.
            const isMisaoMux = !!muxServer && isMisaoWindow(w);
            const muxHook = this.hookStates.get(key);
            if (isMisaoMux && muxState.status === 'idle' && muxHook?.status === 'running'
              && Date.now() - muxState.at < MISAO_STOP_HOOK_GRACE_MS) {
              // The turn's Stop hook has not arrived yet: keep the key running (announce nothing) for the grace.
              // The screen is still checked: a pane waiting on an answer shows the idle glyph and never fires Stop.
              let heldBlocked = false;
              if (w.workerType === 'claude' && muxServer) {
                const heldWindow = findLiveWindow(sessionsByServer.get(w.serverName) ?? [], w.tmuxTarget, w.muxRef);
                heldBlocked = !!heldWindow && await this.isMisaoScreenBlocked(muxServer, w, heldWindow, key);
              }
              decide(key, w.serverName, w.tmuxTarget, 'tier0_mux', heldBlocked ? 'blocked' : 'working', w.taskId ?? undefined, muxState.at,
                heldBlocked ? 'tier2_title' : undefined);
              if (!heldBlocked) decisions.set(key, { ...decisions.get(key)!, heldForStopHook: true });
              next.set(key, {
                serverName: w.serverName,
                target: w.tmuxTarget,
                running: true,
                source: 'manual',
                operation: false,
                taskId: w.taskId ?? undefined,
                label: w.label ?? undefined,
                projectId: w.projectId ?? undefined,
                status: heldBlocked ? 'blocked' : undefined,
                windowId: w.id,
              });
              reasons.delete(key);
              continue;
            }
            const stopConfirmed = isMisaoMux && this.misaoStopHookCompleted(muxState, muxHook);
            if (stopConfirmed) reasons.set(key, 'completed');
            decide(key, w.serverName, w.tmuxTarget, 'tier0_mux', 'idle', w.taskId ?? undefined, muxState.at,
              stopConfirmed ? 'tier1_hook_stop' : undefined);
            // A misao pane whose process exited cannot be waiting on the user, so its screen is not
            // consulted: a blocked verdict would drop the completion recorded above.
            if (muxState.status === 'done' && muxServer && isMisaoWindow(w)) continue;
            tier0IdlePending.set(key, {
              window: w,
              entry: {
                serverName: w.serverName,
                target: w.tmuxTarget,
                running: true,
                source: 'manual',
                operation: false,
                taskId: w.taskId ?? undefined,
                label: w.label ?? undefined,
                projectId: w.projectId ?? undefined,
                windowId: w.id,
              },
            });
            continue;
          }
          // mux working/blocked — for claude, also check screen for blocked
          // (mux blocked detection is unverified; same as supervisor path).
          let effectiveMuxStatus = mapped.state === 'blocked' ? 'blocked' as const : undefined;
          let muxRefinedBy: ActivityRefinedBy | undefined;
          if (w.workerType === 'claude' && effectiveMuxStatus !== 'blocked') {
            const server = servers.get(w.serverName);
            if (server) {
              const sessions = sessionsByServer.get(w.serverName) ?? [];
              const muxWindow = findLiveWindow(sessions, w.tmuxTarget, w.muxRef);
              if (muxWindow && isMisaoWindow(w)) {
                // The Rust core reports blocked from its agent profiles, but a working/idle row can still hide a prompt (and a 0.2.0 Node daemon never reports it): confirm on the screen.
                if (await this.isMisaoScreenBlocked(server, w, muxWindow, key)) {
                  effectiveMuxStatus = 'blocked';
                  muxRefinedBy = 'tier2_title';
                }
              } else if (muxWindow) {
                const { windowSpec: ws } = parseWindowTarget(w.tmuxTarget);
                const pi = extractPaneIndex(ws, muxWindow.index, muxWindow.name);
                const classified = await this.classifyCandidateState(server, w, muxWindow, pi, key);
                if (classified === 'blocked') effectiveMuxStatus = 'blocked';
              }
            }
          }
          decide(key, w.serverName, w.tmuxTarget, 'tier0_mux', effectiveMuxStatus ?? 'working', w.taskId ?? undefined, muxState.at, muxRefinedBy);
          next.set(key, {
            serverName: w.serverName,
            target: w.tmuxTarget,
            running: true,
            source: 'manual',
            operation: false,
            taskId: w.taskId ?? undefined,
            label: w.label ?? undefined,
            projectId: w.projectId ?? undefined,
            status: effectiveMuxStatus,
            windowId: w.id,
          });
          continue;
        }
        // mapped === null → unknown: fall through to lower tiers.
      }

      // A listing that could list the server's other mux but not this window's says nothing about the window: keep its
      // previous state for a bounded time and do not announce it as deleted (#311). A whole-server listing failure is
      // not held (an unreachable agent/ssh server ends its windows as before).
      if (sessionErrors.has(kindSessionErrorKey(w.serverName, w.muxRef?.kind ?? 'tmux'))) {
        const since = this.muxUnavailableSince.get(key) ?? Date.now();
        this.muxUnavailableSince.set(key, since);
        if (Date.now() - since <= MUX_UNAVAILABLE_HOLD_MS) {
          const previous = this.state.get(key);
          if (previous) next.set(key, previous);
          if (this.previousLiveKeys.has(key)) liveKeys.add(key);
          decide(key, w.serverName, w.tmuxTarget, 'none', previous?.running ? (previous.status ?? 'working') : 'none', w.taskId ?? undefined);
          continue;
        }
      } else {
        this.muxUnavailableSince.delete(key);
      }
      const sessions = sessionsByServer.get(w.serverName) ?? [];
      const window = findLiveWindow(sessions, w.tmuxTarget, w.muxRef);
      // null (window gone, i.e. a stale DB row) → idle. Reset both the
      // debounce window and any hook state too: a later resumption must
      // re-earn confirmation from scratch, not resume a stale window.
      if (window === null) {
        this.activityHistory.delete(key);
        this.hookStates.delete(key);
        reasons.set(key, 'deleted');
        decide(key, w.serverName, w.tmuxTarget, 'none', 'offline', w.taskId ?? undefined);
        // The tmux window is gone while its `windows` row survives, so the
        // candidate-inventory diff above cannot see this. Announce it on the
        // live→gone edge only (previousLiveKeys), never on every later tick:
        // a stale row would otherwise re-announce its deletion every 5s.
        if (this.previousLiveKeys.has(key)) deletedKeys.set(key, { windowId: w.id, announce: true });
        continue;
      }
      liveKeys.add(key);

      // Foreground-command check is shared by both the hook path (crash
      // failsafe below) and the heuristic path: a focused shell pane that
      // merely echoes keystrokes also bumps window_activity, so activity
      // freshness/hook state alone is not enough.
      const { windowSpec } = parseWindowTarget(w.tmuxTarget);
      const paneIndex = extractPaneIndex(windowSpec, window.index, window.name);
      const nonShellForeground = hasNonShellForegroundPane(window.panes, paneIndex);
      // Tier 3 alone judges a pane with an unknown foreground by its launch command: see hasNonShellForegroundPane.
      const nonShellLaunchOrForeground = hasNonShellForegroundPane(window.panes, paneIndex, true);

      const entry: AgentActivityEntry = {
        serverName: w.serverName,
        target: w.tmuxTarget,
        running: true,
        source: 'manual',
        operation: false,
        taskId: w.taskId ?? undefined,
        label: w.label ?? undefined,
        projectId: w.projectId ?? undefined,
        windowId: w.id,
      };

      // Tier 1: an event-driven hook signal for this key overrides the Tier 2
      // heuristic entirely.
      const hook = this.hookStates.get(key);
      if (hook) {
        if (!nonShellForeground) {
          // Foreground fell back to a bare shell — the hooked process
          // (claude) has exited, so drop the hook state regardless of its
          // status:
          // - 'running': crash failsafe — claude died without ever firing
          //   its Stop hook; the key must fall back to idle now rather than
          //   staying "running" forever.
          // - 'idle': dropped deliberately too. Keeping 'idle' pinned would
          //   suppress the heuristic for this key forever, so a different
          //   agent launched later in the same pane (e.g. codex, which fires
          //   no Claude Code hooks) could never be detected. Once the pane
          //   has been a bare shell, the hook's claim over this key is over
          //   and the Tier 2 heuristic path must become available again.
          this.hookStates.delete(key);
          this.activityHistory.delete(key);
          // The hooked process is gone (crash failsafe, or it exited after its
          // Stop hook) — that is a process disappearance, not a completion.
          reasons.set(key, 'offline');
          decide(key, w.serverName, w.tmuxTarget, 'tier1_hook', 'offline', w.taskId ?? undefined);
          continue;
        }
        if (hook.status === 'running') {
          // Hook says running, but claude may be showing a permission prompt
          // — check screen content to detect blocked state.
          if (w.workerType === 'claude') {
            const server = servers.get(w.serverName);
            if (server) {
              const classified = await this.classifyCandidateState(server, w, window, paneIndex, key);
              if (classified === 'blocked') {
                decide(key, w.serverName, w.tmuxTarget, 'tier1_hook', 'blocked', w.taskId ?? undefined);
                next.set(key, { ...entry, status: 'blocked' });
                continue;
              } else if (classified === 'error') {
                reasons.set(key, 'api_error');
                decide(key, w.serverName, w.tmuxTarget, 'tier1_hook', 'error', w.taskId ?? undefined);
                continue;
              }
            }
          }
          decide(key, w.serverName, w.tmuxTarget, 'tier1_hook', 'working', w.taskId ?? undefined);
          next.set(key, entry);
          continue;
        }
        // status === 'idle' while the hooked process is still in the
        // foreground: the Stop hook fired, so treat the key as idle and skip
        // the heuristic — focus/typing on the idle TUI must not re-light it
        // as "running". This suppression lasts only as long as the process
        // stays in the foreground: a new UserPromptSubmit hook flips it back
        // to running, and the bare-shell branch above releases the key back
        // to the heuristic once the process exits.
        // The Stop hook firing is an explicit completion signal (Tier 1).
        reasons.set(key, 'completed');
        decide(key, w.serverName, w.tmuxTarget, 'tier1_hook', 'idle', w.taskId ?? undefined);
        continue;
      }

      // No hook signal for this key — try the pane-state classifier (new
      // Tier 2, see paneStateClassifier.ts) before falling back to the
      // original activity-advance heuristic (now Tier 3, used only when the
      // classifier returns 'unknown' — unsupported agentType, e.g. 'generic',
      // or a title/screen it has no rule for). A bare-shell foreground is
      // skipped here: there is no agent process left to own a title, and the
      // heuristic below already treats it as idle immediately.
      if (nonShellForeground) {
        // Guaranteed non-null here: a null server short-circuits sessionsByServer
        // to [] above, which makes findLiveWindow return null and `continue` before
        // this point is ever reached.
        const server = servers.get(w.serverName)!;
        const classified = await this.classifyCandidateState(server, w, window, paneIndex, key);
        if (classified !== 'unknown') {
          // The classifier resolved decisively; the activity-advance debounce
          // is Tier 3's own concept and must not carry over once Tier 2 is
          // able to speak for this key again (e.g. a later tick reverting to
          // 'unknown' must re-earn the debounce from scratch).
          this.activityHistory.delete(key);
          if (classified === 'error') {
            reasons.set(key, 'api_error');
            decide(key, w.serverName, w.tmuxTarget, 'tier2_title', 'error', w.taskId ?? undefined);
            continue;
          }
          if (classified === 'idle') {
            // Tier 2 read the agent's own UI (title/screen) and saw it back at
            // rest — for a key it previously called working, that is a
            // completion.
            reasons.set(key, 'completed');
            decide(key, w.serverName, w.tmuxTarget, 'tier2_title', 'idle', w.taskId ?? undefined);
            continue;
          }
          decide(key, w.serverName, w.tmuxTarget, 'tier2_title', classified, w.taskId ?? undefined);
          next.set(key, { ...entry, status: classified });
          continue;
        }
      }

      // Tier 4: process/transcript evidence for keys no higher tier could
      // speak for. Reaching this point already means Tier 0 (no supervisor
      // state), Tier 1 (no hook state) and Tier 2 (classifier 'unknown', or
      // skipped on a bare-shell foreground) all declined to decide, so a
      // Tier 4 'working' can never overwrite a higher tier's idle — every
      // higher-tier verdict `continue`s or `set`s before this line.
      //
      // Only 'working' is a verdict. The probe's 'idle'/'offline' answers
      // conflate genuine inactivity with "could not tell" (no session linked
      // to the window, unknown agent type, non-local server — see
      // WindowSessionResolver.getActivityStatus), so treating them as a
      // verdict would silence the Tier 3 heuristic for every window whose
      // session was never linked. Tier 4 is therefore purely additive over
      // Tier 3: it can light a window Tier 3 would miss, never darken one
      // Tier 3 would light.
      if (this.isProcessProbeUsableFor(key)) {
        const probe = this.processStates.get(key);
        if (probe?.status === 'working') {
          this.activityHistory.delete(key);
          decide(key, w.serverName, w.tmuxTarget, 'tier4_probe', 'working', w.taskId ?? undefined);
          next.set(key, entry);
          continue;
        }
        // Not working, but the transcript says how this window's last turn
        // ended. That ending is the reason material Tier 3 (a bare freshness
        // heuristic) cannot produce — record it even though the tiers below may
        // still light the key; reasons are only read for keys that stop.
        if (probe && this.isFreshOutcome(probe.completedAt)) reasons.set(key, 'completed');
        else if (probe && this.isFreshOutcome(probe.interruptedAt)) reasons.set(key, 'interrupted');
      }

      // No tier could decide — fall back to Tier 3, the original
      // activity-advance heuristic.
      // Stale activity → idle. Reset the debounce window too: a later
      // resumption must re-earn START_CONFIRM_ADVANCES from scratch.
      if (nowSec - window.activity >= ACTIVITY_THRESHOLD_SEC) {
        this.activityHistory.delete(key);
        // Tier 3 only knows "no fresh output" — it cannot tell a finished turn
        // from an abandoned one, so it must not claim a completion. A reason
        // already recorded by Tier 4 (which read the transcript) is better
        // material and is kept.
        if (!reasons.has(key)) reasons.set(key, 'unknown');
        decide(key, w.serverName, w.tmuxTarget, 'tier3_heuristic', 'idle', w.taskId ?? undefined);
        continue;
      }
      if (!nonShellLaunchOrForeground) {
        this.activityHistory.delete(key);
        if (!reasons.has(key)) reasons.set(key, 'offline');
        decide(key, w.serverName, w.tmuxTarget, 'tier3_heuristic', 'offline', w.taskId ?? undefined);
        continue;
      }

      // Already confirmed running as manual in the previous tick: continuation
      // is governed purely by the freshness check above, no further debounce.
      // A key previously running as 'operation' must NOT ride this shortcut:
      // when the operation run ends, residual pane output (prompt redraw etc.)
      // would otherwise flip it straight to manual-running undebounced and
      // later produce a spurious "agent stopped" notification on top of the
      // task-done one. It must re-earn START_CONFIRM_ADVANCES like any new key.
      const previous = this.state.get(key);
      if (previous?.source === 'manual') {
        decide(key, w.serverName, w.tmuxTarget, 'tier3_heuristic', 'working', w.taskId ?? undefined);
        next.set(key, entry);
        continue;
      }

      // Not yet confirmed: require START_CONFIRM_ADVANCES activity advances
      // within the trailing START_WINDOW_TICKS-tick sliding window. Advances
      // need not be consecutive — an intermittent (burst-style) agent that
      // only writes output every ~15s still accumulates two advances inside
      // the window and gets confirmed, while a lone advance that is never
      // followed up (a focus redraw) ages out of the window and is forgotten.
      const prev = this.activityHistory.get(key);
      const advanced = prev !== undefined && window.activity > prev.lastActivity;
      const oldestValidTick = this.tickCounter - START_WINDOW_TICKS;
      const advanceTicks = (prev?.advanceTicks ?? []).filter((t) => t > oldestValidTick);
      if (advanced) advanceTicks.push(this.tickCounter);
      this.activityHistory.set(key, { lastActivity: window.activity, advanceTicks });
      if (advanceTicks.length < START_CONFIRM_ADVANCES) {
        if (!reasons.has(key)) reasons.set(key, 'unknown');
        decide(key, w.serverName, w.tmuxTarget, 'tier3_heuristic', 'idle', w.taskId ?? undefined);
        continue;
      }

      decide(key, w.serverName, w.tmuxTarget, 'tier3_heuristic', 'working', w.taskId ?? undefined);
      next.set(key, entry);
    }

    // Tier 0 idle → blocked refinement, for the keys queued above only.
    await this.refineTier0IdleKeys(tier0IdlePending, servers, sessionsByServer, sessionErrors, next, reasons, decisions);

    // Attach the same title inputs to every activity source.
    for (const [key, entry] of next) {
      const dbWin = windowByKey.get(key);
      const sessions = sessionsByServer.get(entry.serverName);
      const win = sessions && findLiveWindow(sessions, entry.target, dbWin?.muxRef);
      const { windowSpec } = parseWindowTarget(entry.target);
      const pi = win ? extractPaneIndex(windowSpec, win.index, win.name) : null;
      const relevant = win ? selectRelevantPanes(win.panes, pi) : [];
      const pane = relevant.find((p) => p.active) ?? relevant[0];
      const taskId = dbWin?.taskId ?? entry.taskId;
      next.set(key, {
        ...entry,
        ...(dbWin ? { label: dbWin.label ?? undefined, labelSource: dbWin.labelSource, workerType: dbWin.workerType ?? undefined, windowType: dbWin.windowType } : {}),
        ...(taskId != null ? { taskTitle: this.taskRepo?.findById(taskId)?.title } : {}),
        ...(pane ? { paneTitle: pane.title, paneCommand: pane.command, paneName: getRelevantPaneName(win!.panes, pi) } : {}),
      });
    }

    // Expire `done` mux entries: the agent session is finished, so the mux's
    // state is no longer authoritative. Removing the entry lets lower tiers
    // take over on subsequent ticks (e.g. the window may be reused).
    for (const [key, mux] of this.muxStates) {
      if (mux.status === 'done' && muxStatesAtStart.has(mux)) this.muxStates.delete(key);
    }

    this.previousLiveKeys = liveKeys;
    this.mergeMuxDecisions(decisions);
    return { next, reasons, deletedKeys, decisions };
  }

  /**
   * Tier 2: classify a candidate's liveness from its pane title, consulting a
   * `capture-pane` screen tail in two cases — a claude title that cannot be
   * trusted on its own (see below), and a title the classifier has no rule for
   * at all, which is additionally gated on this window's activity having
   * advanced since the last tick (cost containment: a window
   * producing no output has nothing new to read). Screen reads go through
   * screenVerdict(), so a pane that is not redrawing costs no repeat
   * `capture-pane` regardless of which case brought us here.
   *
   * Returns 'unknown' when the classifier has no rule for this
   * agentType/title/screen combination, telling the caller to fall back to the
   * activity-advance heuristic (Tier 3).
   */
  private async classifyCandidateState(
    server: ServerConfig,
    w: AgentWindow,
    window: TmuxWindow,
    paneIndex: MuxPaneIndex | null,
    key: string,
  ): Promise<PaneAgentState> {
    if (!(CLASSIFIABLE_AGENT_TYPES as readonly string[]).includes(w.workerType)) return 'unknown';

    const paneTitle = getRelevantPaneTitle(window.panes, paneIndex);
    const titleOnly = classifyPaneState({ paneTitle, agentType: w.workerType });

    // Claude's title means "not waiting on the user" in both directions while
    // it *is* waiting: the working spinner stays up during a permission prompt,
    // and the idle glyph (`✳ `) stays up during an AskUserQuestion selection.
    // Only the screen tells those apart, so both verdicts are confirmed against
    // it — a blocked screen turns either one into 'blocked', and nothing else
    // about the title's verdict changes.
    if (w.workerType === 'claude' && (titleOnly === 'working' || titleOnly === 'idle')) {
      const verdict = await this.screenVerdict(server, w, window, paneIndex, key);
      if (verdict === 'blocked' || verdict === 'error') return verdict;
      if (verdict === 'not_blocked') return titleOnly;
      // Could not read the screen: the title alone is exactly what is untrustworthy
      // here, so hold the previous tick's status rather than acting on it.
      return this.heldStatusOnUnknown(key) ?? titleOnly;
    }

    if (titleOnly !== 'unknown') return titleOnly;

    const prevHistory = this.activityHistory.get(key);
    const activityAdvanced = prevHistory !== undefined && window.activity > prevHistory.lastActivity;
    if (!activityAdvanced) return 'unknown';

    const target = screenTargetFor(w, window, paneIndex);
    if (!target) return 'unknown';
    const screenTail = await this.captureScreenTail(server, target.ref, target.ordinal);
    if (screenTail === null) return 'unknown';
    return classifyPaneState({ paneTitle, agentType: w.workerType, screenTail });
  }

  /**
   * Tier 0 idle refinement: a supervisor decides from the pane *title*, and
   * claude keeps its idle glyph (`✳ `) in the title while an AskUserQuestion
   * selection is open — so a Tier 0 `idle` can really mean "waiting on the
   * user". For those keys only, Tier 2's pane classification is consulted as
   * well, and a `blocked` verdict keeps the key running (as a blocked entry)
   * instead of announcing a completion.
   *
   * Strictly one-directional: a Tier 2 answer of idle or working alike leaves
   * Tier 0's idle standing. Promoting idle → working here would break the
   * ladder invariant that a lower rung can never overrule a higher one; only
   * the blocked refinement is allowed, because it does not contradict "not
   * working", it only says the agent has not finished.
   *
   * A screen check that could not answer at all (capture-pane failed, or this
   * server's tmux snapshot is missing) is not "not blocked": it holds the
   * previous tick's status instead, so a momentary tmux failure cannot announce
   * a completion for a pane still sitting on its selection prompt. See
   * heldStatusOnUnknown for the bound on that hold.
   *
   * Scoped to `windows`-table candidates, the keys this misreading was
   * observed on (a hand-launched supervised claude pane). Two neighbours are
   * deliberately left alone: a pure-supervised key (no `windows` row, see
   * collectPureSupervisedEntries) has no stored worker type to classify its
   * pane against, and a registered execution run reports its own waiting state
   * through the task itself — its agent is driven by markers, not by the
   * interactive selection UI this refinement reads.
   */
  private async refineTier0IdleKeys(
    pending: Map<string, { window: AgentWindow; entry: AgentActivityEntry }>,
    servers: Map<string, ServerConfig | null>,
    sessionsByServer: Map<string, TmuxSession[]>,
    sessionErrors: Set<string>,
    next: Map<string, AgentActivityEntry>,
    reasons: Map<string, AgentActivityStopReason>,
    decisions: Map<string, ActivityDecision>,
  ): Promise<void> {
    for (const [key, { window: w, entry }] of pending) {
      const status = await this.refinedStatusFor(key, w, servers, sessionsByServer, sessionErrors);
      if (!status) continue;

      if (status === 'error') {
        reasons.set(key, 'api_error');
        const decision = decisions.get(key);
        if (decision) decisions.set(key, { ...decision, state: 'error', refinedBy: 'tier2_title' });
        continue;
      }

      next.set(key, { ...entry, status });
      // The key is running after all, so the completion recorded at the Tier 0
      // rung must not fire. It is recorded again — and then read — on the tick
      // where the pane stops being blocked (or where the hold expires).
      reasons.delete(key);
      // Attribution stays with Tier 0 (it decided "not working"); the refining
      // rung is reported alongside it so the diagnostics panel can render this
      // row as "Tier 0 idle + Tier 2 blocked".
      const decision = decisions.get(key);
      if (decision) decisions.set(key, { ...decision, state: status, refinedBy: 'tier2_title' });
    }
  }

  /**
   * The status a Tier 0 idle key should keep this tick, or null to let its idle
   * (and the completion recorded with it) stand. Resolves the pane, reads the
   * screen through the cache, and maps the tri-state answer: 'blocked' keeps
   * the key running as blocked, 'not_blocked' releases it, and 'unknown' —
   * including a server whose `listSessions` failed this tick — holds the
   * previous tick's status.
   */
  private async refinedStatusFor(
    key: string,
    w: AgentWindow,
    servers: Map<string, ServerConfig | null>,
    sessionsByServer: Map<string, TmuxSession[]>,
    sessionErrors: Set<string>,
  ): Promise<'working' | 'blocked' | 'error' | null> {
    // Both of these are permanent facts rather than a failed look, so they
    // release the key instead of holding it: an agent type the classifier has
    // no rules for can never produce a blocked verdict, and a missing server
    // config is not going to resolve on the next tick either.
    if (!(CLASSIFIABLE_AGENT_TYPES as readonly string[]).includes(w.workerType)) return null;
    const server = servers.get(w.serverName);
    if (!server) return null;
    // The snapshot this tick's window lookup would use is missing, so "window
    // not found" below would be a lie — treat it as unreadable.
    if (sessionErrors.has(w.serverName) || sessionErrors.has(kindSessionErrorKey(w.serverName, w.muxRef?.kind ?? 'tmux'))) return this.heldStatusOnUnknown(key);
    // A successful listing that does not contain the window means the pane is
    // genuinely gone; nothing is waiting on the user there.
    const window = findLiveWindow(sessionsByServer.get(w.serverName) ?? [], w.tmuxTarget, w.muxRef);
    if (!window) return null;

    const { windowSpec } = parseWindowTarget(w.tmuxTarget);
    const paneIndex = extractPaneIndex(windowSpec, window.index, window.name);
    const verdict = await this.screenVerdict(server, w, window, paneIndex, key);
    if (verdict === 'blocked' || verdict === 'error') return verdict;
    if (verdict === 'unknown') return this.heldStatusOnUnknown(key);
    return null;
  }

  /**
   * Whether a pane whose *title* says it is not waiting is in fact waiting on
   * the user, answered from the cache whenever re-reading the pane cannot
   * change the answer:
   * - already checked on this tick (the prefetch pass below warms exactly the
   *   keys this tick's ladder will ask about), or
   * - the last successful check said 'not_blocked' AND the window has produced
   *   no output since (`window_activity` unchanged) AND that check ran in a
   *   later second than the activity it observed — so nothing can have been
   *   drawn since without advancing activity. This is what keeps a permanently
   *   idle registered pane from costing a `capture-pane` every 5 seconds.
   *
   * A cached 'blocked' is deliberately never reused: noticing the moment the
   * prompt clears is the whole point, and a pane that only redraws its input
   * box may not advance activity enough to invalidate the cache by itself.
   */
  private async screenVerdict(
    server: ServerConfig,
    w: AgentWindow,
    window: TmuxWindow,
    paneIndex: MuxPaneIndex | null,
    key: string,
  ): Promise<ScreenVerdict> {
    const cached = this.screenChecks.get(key);
    if (cached?.tick === this.tickCounter) return cached.verdict;
    if (
      cached?.verdict === 'not_blocked'
      && cached.okActivityAt === window.activity
      && (cached.okCapturedAtSec ?? 0) > cached.okActivityAt
    ) {
      this.screenChecks.set(key, { ...cached, tick: this.tickCounter });
      return cached.verdict;
    }

    const verdict = await this.readScreenVerdict(server, w, window, paneIndex);
    if (verdict === 'unknown') {
      this.screenChecks.set(key, {
        ...cached,
        tick: this.tickCounter,
        verdict,
        // Keep the start of the run, so the hold below expires on the age of
        // the *first* failure rather than being reset by every later one.
        unknownSince: cached?.unknownSince ?? Date.now(),
      });
    } else {
      this.screenChecks.set(key, {
        tick: this.tickCounter,
        verdict,
        okActivityAt: window.activity,
        okCapturedAtSec: Math.floor(Date.now() / 1000),
      });
    }
    return verdict;
  }

  /**
   * Read the pane's screen and classify it, without caching. 'unknown' when the
   * screen could not be read at all (capture-pane failed or exited non-zero) or
   * when the classifier has no rules for this agent type — both mean "could not
   * look", which callers must not confuse with "looked, and it is not blocked".
   */
  private async readScreenVerdict(
    server: ServerConfig,
    w: AgentWindow,
    window: TmuxWindow,
    paneIndex: MuxPaneIndex | null,
  ): Promise<ScreenVerdict> {
    if (!(CLASSIFIABLE_AGENT_TYPES as readonly string[]).includes(w.workerType)) return 'unknown';
    const target = screenTargetFor(w, window, paneIndex);
    if (!target) return 'unknown';
    const screenTail = await this.captureScreenTail(server, target.ref, target.ordinal);
    if (screenTail === null) return 'unknown';
    const paneTitle = getRelevantPaneTitle(window.panes, paneIndex);
    const state = classifyPaneState({ paneTitle, agentType: w.workerType, screenTail });
    return state === 'blocked' || state === 'error' ? state : 'not_blocked';
  }

  /**
   * Whether a misao window's screen says it is waiting on the user. The Rust
   * core reports `blocked` from its agent profiles (a 0.2.0 Node daemon never
   * does), but Tier 0 mux's working/idle is still confirmed against the screen
   * directly, with no title pre-check. 'blocked' is the only
   * refinement (a working/idle mux state is never promoted); a screen that could
   * not be read holds the previous tick's status, like the Tier 0 idle refinement.
   */
  private async isMisaoScreenBlocked(
    server: ServerConfig,
    w: AgentWindow,
    window: TmuxWindow,
    key: string,
  ): Promise<boolean> {
    const verdict = await this.screenVerdict(server, w, window, null, key);
    if (verdict === 'unknown') return this.heldStatusOnUnknown(key) === 'blocked';
    return verdict === 'blocked';
  }

  /**
   * What to publish for a key whose screen check could not answer: the status
   * the previous tick published, so a transient capture/tmux failure neither
   * invents a completion for a pane that is still waiting on the user, nor
   * drops one that was already blocked.
   *
   * This is a *deferral*, not a promotion — the key keeps the status it already
   * had, never a better one — and it is bounded: once the failures have lasted
   * UNKNOWN_HOLD_MS the tier's own verdict stands again, so an unreadable pane
   * cannot pin a stale running row forever. Returns null when there is nothing
   * to hold (the key was not running) or the hold has expired.
   */
  private heldStatusOnUnknown(key: string): 'working' | 'blocked' | null {
    const previous = this.state.get(key);
    if (!previous) return null;
    const unknownSince = this.screenChecks.get(key)?.unknownSince;
    if (unknownSince !== undefined && Date.now() - unknownSince > UNKNOWN_HOLD_MS) return null;
    return previous.status === 'blocked' ? 'blocked' : 'working';
  }

  /**
   * Warm the screen-verdict cache for every candidate whose pane this tick's
   * ladder is going to ask about, running the captures per server with bounded
   * concurrency (SCREEN_CHECK_CONCURRENCY). The per-key ladder below then hits
   * the same-tick cache instead of awaiting one tmux round trip after another —
   * the difference between a tick costing the sum of every pane's latency and
   * costing the slowest few.
   */
  private async prefetchScreenVerdicts(
    candidates: AgentWindow[],
    servers: Map<string, ServerConfig | null>,
    sessionsByServer: Map<string, TmuxSession[]>,
  ): Promise<void> {
    const tasksByServer = new Map<string, Array<() => Promise<void>>>();
    for (const w of candidates) {
      const server = servers.get(w.serverName);
      if (!server) continue;
      const window = findLiveWindow(sessionsByServer.get(w.serverName) ?? [], w.tmuxTarget, w.muxRef);
      if (!window) continue;
      const { windowSpec } = parseWindowTarget(w.tmuxTarget);
      const paneIndex = extractPaneIndex(windowSpec, window.index, window.name);
      const key = windowKey(w.serverName, w.tmuxTarget);
      if (!this.willConsultScreen(w, window, paneIndex, key)) continue;
      const tasks = tasksByServer.get(w.serverName) ?? [];
      tasks.push(async () => { await this.screenVerdict(server, w, window, paneIndex, key); });
      tasksByServer.set(w.serverName, tasks);
    }
    await Promise.all([...tasksByServer.values()]
      .map((tasks) => runWithConcurrency(tasks, SCREEN_CHECK_CONCURRENCY)));
  }

  /**
   * Whether this tick's ladder will consult the pane's screen for a candidate —
   * kept in sync with the two places that call screenVerdict(): the Tier 0 idle
   * refinement (any classifiable agent) and the claude title confirmation in
   * classifyCandidateState. Reading it wrong only costs (or saves) a prefetch;
   * the ladder itself still asks, and a missed prefetch simply captures inline.
   */
  private willConsultScreen(w: AgentWindow, window: TmuxWindow, paneIndex: MuxPaneIndex | null, key: string): boolean {
    if (!(CLASSIFIABLE_AGENT_TYPES as readonly string[]).includes(w.workerType)) return false;
    if (this.supervisorStates.get(key)?.status === 'idle') return true;
    if (w.workerType !== 'claude') return false;
    const paneTitle = getRelevantPaneTitle(window.panes, paneIndex);
    const titleOnly = classifyPaneState({ paneTitle, agentType: w.workerType });
    return titleOnly === 'working' || titleOnly === 'idle';
  }

  /** Like warnDriverUnavailableOnChange, for one mux of a server whose other muxes were listed. */
  /** Warned only when the server has windows of that mux; otherwise (misao not installed on a local server) debug. */
  private warnKindUnavailableOnChange(serverName: string, kind: MuxDriverKind, reason: string, hasWindows: boolean): void {
    const warned = `${kind}: ${reason}`;
    if (this.unavailableDriverReasons.get(serverName) === warned) return;
    this.unavailableDriverReasons.set(serverName, warned);
    const message = `[agent-activity] mux driver unavailable for server ${serverName} (${warned}); skipping its ${kind} windows`;
    if (hasWindows) console.warn(message); else console.debug(message);
  }

  private warnDriverUnavailableOnChange(serverName: string, err: unknown): void {
    if (!(err instanceof MuxDriverUnavailableError)) return;
    if (this.unavailableDriverReasons.get(serverName) === err.reason) return;
    this.unavailableDriverReasons.set(serverName, err.reason);
    console.warn(`[agent-activity] mux driver unavailable for server ${serverName} (${err.kind}: ${err.reason}); skipping it`);
  }

  private async captureScreenTail(
    server: ServerConfig,
    muxRef: MuxRef,
    paneOrdinal: number,
  ): Promise<string | null> {
    try {
      const driver = this.muxDriverRegistry.resolve(server);
      const handle = await driver.resolvePane(server, muxRef, paneOrdinal as PaneOrdinal);
      const { stdout, code } = await driver.captureScreen(server, handle, -30);
      if (code !== 0) return null;
      return stdout;
    } catch {
      return null;
    }
  }

  /**
   * Populates `next` with entries for supervisorStates keys that neither an
   * operation run nor a windows-table candidate already covers — see
   * collect() step 3. Extracted so collect() itself does not have to grow
   * further; a `running: false`/absent supervisor state simply contributes
   * no entry, mirroring how every other source represents "not running" as
   * key-absence rather than an explicit false flag.
   */
  private collectPureSupervisedEntries(
    operationKeys: Set<string>,
    candidateKeys: ReadonlyMap<string, number>,
    next: Map<string, AgentActivityEntry>,
    decisions: Map<string, ActivityDecision>,
  ): void {
    for (const [key, sv] of this.supervisorStates) {
      if (operationKeys.has(key) || candidateKeys.has(key)) continue;
      decisions.set(key, {
        serverName: sv.serverName,
        target: sv.target,
        taskId: sv.taskId ?? undefined,
        decidedBy: 'tier0_supervisor',
        state: sv.status !== 'running' ? 'idle' : sv.agentStatus === 'blocked' ? 'blocked' : 'working',
        evidenceAt: sv.at,
      });
      if (sv.status !== 'running') continue;
      next.set(key, {
        serverName: sv.serverName,
        target: sv.target,
        running: true,
        source: 'supervised',
        operation: false,
        taskId: sv.taskId ?? undefined,
        label: sv.label ?? undefined,
        status: sv.agentStatus,
      });
    }
  }

  /** True when a probe-reported ending is recent enough to act on. */
  private isFreshOutcome(at: number | null): boolean {
    return at !== null && Date.now() - at <= COMPLETION_SYNTHESIS_MAX_AGE_MS;
  }

  /**
   * Resolve why a key that was running is not anymore. The ladder recorded the
   * reason at the rung that decided it; anything it could not attribute falls
   * back to 'unknown' — except a supervised entry whose supervisor connection
   * itself is gone (child_exit / WS disconnect), which is a process/connection
   * disappearance rather than a completion.
   */
  private stopReason(
    key: string,
    previous: AgentActivityEntry,
    reasons: Map<string, AgentActivityStopReason>,
  ): AgentActivityStopReason {
    const recorded = reasons.get(key);
    if (recorded) return recorded;
    if (previous.source === 'supervised' && !this.supervisorStates.has(key)) return 'offline';
    return 'unknown';
  }

  /**
   * Announce completions the tick loop cannot see because the turn was shorter
   * than the polling interval: the key was never in `state` (no tick ever
   * caught it working), yet the Tier 4 probe reports a `terminal_final` written
   * moments ago. Deduped on the completion's own timestamp, so the same ending
   * is announced exactly once. This is what replaces the old "keep terminal_final
   * looking `working` for 120s so the client can observe a working→idle edge"
   * hack (P3).
   */
  private emitSynthesizedCompletions(next: Map<string, AgentActivityEntry>, deletedKeys: DeletedKeys): void {
    for (const key of deletedKeys.keys()) {
      // The window is gone: its cached probe answer (taken while it still
      // existed) must not resurrect it as a completion right after the
      // deletion was announced — the client would rebuild the very finished
      // row the deletion just removed. Drop the cached answer outright so no
      // later tick can either, until the probe refreshes without it.
      this.processStates.delete(key);
      this.emittedCompletions.delete(key);
    }
    for (const [key, probe] of this.processStates) {
      if (next.has(key) || this.state.has(key)) continue;
      const completedAt = probe.completedAt;
      if (!this.isFreshOutcome(completedAt) || completedAt === null) continue;
      if (this.emittedCompletions.get(key) === completedAt) continue;
      this.emittedCompletions.set(key, completedAt);
      // Attribution: a run that started and finished between two ticks is
      // still an operation, and announcing it as a hand-launched agent makes
      // the client raise an "agent finished" notification on top of the task's
      // own task_done. recentOperationMeta keeps that attribution alive for a
      // short window after the run leaves getRunning().
      const operationMeta = this.recentOperationMeta.get(key);
      const windowId = this.windowIdByKey.get(key);
      const win = windowId == null ? undefined : this.windowRepo.findById(windowId);
      const taskId = operationMeta?.taskId ?? probe.taskId;
      this.notificationBus.emit({
        type: 'agent:activity',
        payload: {
          serverName: probe.serverName,
          target: probe.target,
          running: false,
          source: operationMeta ? 'operation' : 'manual',
          operation: operationMeta !== undefined,
          taskId,
          label: win?.label ?? probe.label,
          labelSource: win?.labelSource,
          workerType: win?.workerType ?? undefined,
          windowType: win?.windowType,
          taskTitle: taskId == null ? undefined : this.taskRepo?.findById(taskId)?.title,
          projectId: probe.projectId,
          windowId,
          reason: 'completed',
        },
      });
    }
  }

  private emitTransitions(
    next: Map<string, AgentActivityEntry>,
    reasons: Map<string, AgentActivityStopReason>,
    deletedKeys: DeletedKeys,
  ): void {
    for (const [key, entry] of next) {
      const previous = this.state.get(key);
      // Emit both on a brand-new key and on a status flip (e.g.
      // working → blocked) for an already-running key — otherwise a pane
      // that only becomes blocked mid-run (after its initial "running" emit
      // already fired) would never surface the transition at all.
      if (previous === undefined || previous.status !== entry.status) {
        this.lastTransitions.set(key, { running: true, at: Date.now() });
        this.notificationBus.emit({
          type: 'agent:activity',
          payload: {
            serverName: entry.serverName,
            target: entry.target,
            running: true,
            source: entry.source,
            operation: entry.operation,
            taskId: entry.taskId,
            label: entry.label,
            labelSource: entry.labelSource,
            taskTitle: entry.taskTitle,
            workerType: entry.workerType,
            windowType: entry.windowType,
            paneTitle: entry.paneTitle,
            paneCommand: entry.paneCommand,
            projectId: entry.projectId,
            status: entry.status,
            paneName: entry.paneName,
            windowId: entry.windowId,
          },
        });
        if (previous === undefined) {
          this.onActivityDetected?.(entry.serverName, entry.target);
        }
      }
    }
    const runningIds = new Set([...next.values()].flatMap((entry) => entry.windowId ?? []));
    for (const [key, entry] of this.state) {
      // A renamed window runs on under its new key, announced above: a stop for the same window id would end it.
      if (!next.has(key) && !(entry.windowId !== undefined && runningIds.has(entry.windowId))) {
        const reason = this.stopReason(key, entry, reasons);
        // Remember an announced completion so the synthesis pass below cannot
        // announce the same ending a second time.
        if (reason === 'completed') {
          const completedAt = this.processStates.get(key)?.completedAt;
          if (completedAt != null) this.emittedCompletions.set(key, completedAt);
        }
        this.lastTransitions.set(key, { running: false, reason, at: Date.now() });
        this.notificationBus.emit({
          type: 'agent:activity',
          payload: {
            serverName: entry.serverName,
            target: entry.target,
            running: false,
            source: entry.source,
            status: entry.status,
            operation: entry.operation,
            taskId: entry.taskId,
            label: entry.label,
            labelSource: entry.labelSource,
            taskTitle: entry.taskTitle,
            workerType: entry.workerType,
            windowType: entry.windowType,
            paneTitle: entry.paneTitle,
            paneCommand: entry.paneCommand,
            projectId: entry.projectId,
            paneName: entry.paneName,
            windowId: entry.windowId,
            reason,
          },
        });
      }
    }

    // A window deleted while already idle emits no transition above (it was not
    // in `state`), yet consumers must drop its finished row immediately. This is
    // one-shot by construction: `deletedKeys` holds only rows that vanished from
    // the candidate inventory on *this* tick.
    for (const [key, { windowId, announce }] of deletedKeys) {
      if (!announce || this.state.has(key) || next.has(key)) continue;
      const [serverName, target] = splitWindowKey(key);
      this.lastTransitions.set(key, { running: false, reason: 'deleted', at: Date.now() });
      this.notificationBus.emit({
        type: 'agent:activity',
        payload: { serverName, target, running: false, source: 'manual', operation: false, reason: 'deleted', windowId },
      });
    }

    this.emitSynthesizedCompletions(next, deletedKeys);

    // Diagnostics memo only — bound its growth by age (keys are never reused for
    // task windows, whose targets carry a random suffix per run).
    const transitionCutoff = Date.now() - LAST_TRANSITION_TTL_MS;
    for (const [key, transition] of this.lastTransitions) {
      if (transition.at < transitionCutoff) this.lastTransitions.delete(key);
    }
  }
}
