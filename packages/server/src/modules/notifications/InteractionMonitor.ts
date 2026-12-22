import type { IWindowRepository } from '../windows/Window';
import { isAgentWindow } from '../windows/Window';
import { windowSpecMatches } from '../tmux/types';
import { parseWindowTarget } from '../operations/AgentActivityMonitor';
import { asPaneHandle } from '@azito/shared';
import type { PaneHandleResolver } from '../operations/PaneHandleResolver';
import { digitKeyBlocker, isDigitKeyAnswerable, type DigitKeyBlocker, type InteractionContent, type InteractionContentIssue } from './interactionContent';

/**
 * Event-driven pending-answer signal delivered by a Claude Code Notification hook
 * (`harness/hooks/azito-interaction.sh`) via `POST /api/webhooks/agent-interaction`.
 * Identifies the tmux pane the hook fired from — resolved against the `windows`
 * table, mirroring `AgentActivityMonitor.recordHookSignal`'s matching approach (see
 * that file's `parseWindowTarget`/`windowSpecMatches` usage). `'cancel'` is part of
 * the normalized contract for future extension but has no caller yet (v1 only ever
 * sends `'open'` — see `harness/hooks/azito-interaction.sh` and the webhook route).
 */
export interface InteractionSignal {
  serverName: string;
  /**
   * A tmux pane's coordinates, matched against the `windows` table here — or, for a signal
   * whose sender the hub already resolved to a window (a misao pane id), that window.
   */
  target: {
    sessionName: string;
    windowIndex: number;
    windowName: string;
    paneIndex: number;
  } | {
    windowId: number;
    paneIndex: number;
  };
  event: 'open' | 'cancel';
  timestamp: number;
  muxPaneRef?: string;
  /**
   * The question itself, when the signal source could supply it (PermissionRequest hook,
   * `harness/hooks/azito-question.sh`). Optional because the other signal source — the
   * Notification hook — has no access to the tool input and can only report *that* an
   * answer is being waited on. A signal without content still opens the pending state; it
   * just degrades the chat view to the banner instead of a question card.
   */
  content?: InteractionContent;
  /** Why a PermissionRequest signal carries no `content` (reported by the hook, or found invalid by the webhook). */
  contentIssue?: InteractionContentIssue;
}

/**
 * The agent made progress in a pane (UserPromptSubmit / Stop / SessionStart hook): whatever question
 * that pane had open is no longer open. Same addressing as an open signal.
 */
export type AgentProgressSignal = Pick<InteractionSignal, 'serverName' | 'target' | 'muxPaneRef'>;

interface PendingState {
  openedAt: number;
  /**
   * Every window ID resolved from the same signal (a project-owned window row
   * and a task-owned window row can both point at the same tmux target — same
   * serverName+session+windowIndex+pane — so one signal can match more than
   * one `windows` row, mirroring `AgentActivityMonitor.recordHookSignal`,
   * which also updates every matching row rather than just the first).
   * Recorded once at signal time so `clear(windowId)` can look this array up
   * and close every sibling symmetrically with how `recordSignal()` opened
   * them all, without needing to re-resolve against the windows table.
   */
  siblingIds: number[];
  /**
   * The tmux pane index the signal fired from. A window can hold several panes, and only the
   * one the agent is blocked in has a picker open — a digit delivered to any other pane lands
   * in whatever is running there (a shell, a second agent's prompt). Recorded so an answer can
   * be pinned to the pane that actually asked, instead of trusting the pane the client names.
   */
  paneIndex: number;
  /**
   * The question, when a content-bearing signal has been seen for this window. Absent when
   * only contentless signals (Notification hook) have arrived — the chat view then shows the
   * banner rather than the question.
   */
  content?: InteractionContent;
  /** Why the question's content is missing, when the hook or the webhook knew. Replaced together with `content` by a signal that names a question. */
  contentIssue?: InteractionContentIssue;
}

/** `consumePendingAnswer` の判定材料（呼び出し側が渡す「いま回答しようとしている対象」）。 */
export interface PendingAnswerClaim {
  /** 表示していた質問の世代識別子（pendingQuestion.openedAt）。 */
  openedAt: number;
  /** 選択肢の番号（1 始まり、= 送出する数字キー）。 */
  optionNumber: number;
  /** 送出先として解決済みのペイン index。シグナル元と一致しなければ回答は成立しない。 */
  paneIndex: number;
}

/**
 * Extract the pane index named by a `windowSpec[.pane]` target, if any — mirrors
 * the identically named private helper in AgentActivityMonitor.ts (duplicated
 * rather than shared: it is a few lines of pure logic and the two monitors are
 * deliberately independent, see the class doc comment on InteractionMonitor).
 */
function extractPaneIndex(windowSpec: string, windowIndex: number, windowName: string): number | null {
  const specMatchesWindow = (spec: string): boolean =>
    spec !== '' && (/^\d+$/.test(spec) ? spec === String(windowIndex) : spec === windowName);
  if (specMatchesWindow(windowSpec)) return null;
  const m = windowSpec.match(/\.(\d+)$/);
  if (!m) return null;
  const stripped = windowSpec.slice(0, -m[0].length);
  return specMatchesWindow(stripped) ? parseInt(m[1], 10) : null;
}

/**
 * Tracks, in memory only, which windows are currently waiting on a user answer. A signal opens
 * the state and nothing closes it by the clock: a question can sit unanswered for hours, so a
 * timeout would hide it while the terminal still shows it. Memory-only means a hub restart forgets
 * open questions (the transcript still holds them; see docs/{ja,en}/activity-detection.md).
 *
 * "open" is best-effort (a hook signal naming no known window is dropped; `recordSignal` reports
 * how many windows it matched so the webhook can log the drop). "close" is any of:
 * - the chat answered it (`consumePendingAnswer`)
 * - a transcript entry newer than the signal appeared (the polling read path calls `clear()`;
 *   the answer's tool_result is such an entry — see modules/transcripts/routes.ts)
 * - the agent made progress in the same pane (`releaseOnAgentProgress`: UserPromptSubmit, Stop,
 *   SessionStart hooks), which also covers a question that was cancelled or whose transcript
 *   entry never arrives
 * - the window disappearing from the `windows` table (checked on read, and swept on every open
 *   signal so the map cannot keep windows that no one reads again)
 * - a newer open signal for the same window, which replaces it
 */
export class InteractionMonitor {
  private pending = new Map<number, PendingState>();

  constructor(
    private windowRepo: IWindowRepository,
    private paneHandleResolver?: PaneHandleResolver,
  ) {}

  /**
   * Resolve the signal to every matching window (same matching approach as
   * AgentActivityMonitor.recordHookSignal: serverName + sessionName +
   * windowSpec, with an optional pane-suffix pin — looping over the full
   * `windows` table rather than stopping at the first match, since a
   * project-owned row and a task-owned row can both point at the same tmux
   * target) and update pending state for all of them. Returns how many windows
   * the signal matched; 0 means it named no known agent window and was dropped.
   */
  recordSignal(signal: InteractionSignal): number {
    const windowIds = this.resolveWindowIds(signal);
    if (windowIds.length === 0) return 0;
    this.sweepVanishedWindows();

    if (signal.event === 'cancel') {
      for (const windowId of windowIds) this.pending.delete(windowId);
      return windowIds.length;
    }

    for (const windowId of windowIds) {
      // Content beats no content, regardless of arrival order. The two hooks that can open the
      // same pending state fire at very different times — PermissionRequest (with content) the
      // instant the picker opens, Notification (contentless) roughly 60s later — so the common
      // case is a contentless signal arriving *after* the real question. Overwriting would
      // silently downgrade an answerable card back to a bare banner mid-question. A later
      // content-bearing signal does overwrite (it names a newer question). Only a still-live
      // state carries over: one whose window is gone is treated as absent, same as everywhere else.
      // A signal that names the question's content, or why it has none, is about a newer question and
      // replaces both; a bare signal keeps what is known.
      const previous = this.getValidState(windowId);
      const namesQuestion = signal.content !== undefined || signal.contentIssue !== undefined;
      this.pending.set(windowId, {
        openedAt: signal.timestamp,
        siblingIds: windowIds,
        paneIndex: signal.target.paneIndex,
        content: namesQuestion ? signal.content : previous?.content,
        contentIssue: namesQuestion ? signal.contentIssue : previous?.contentIssue,
      });
    }
    return windowIds.length;
  }

  /**
   * The agent moved on in `signal`'s pane, so a question that pane had open is over. Only the pane
   * that asked releases it: a split pane's Stop must not close the first pane's picker. Returns the
   * number of windows released.
   */
  releaseOnAgentProgress(signal: AgentProgressSignal): number {
    if (this.pending.size === 0) return 0;
    let released = 0;
    for (const windowId of this.resolveWindowIds(signal)) {
      const state = this.pending.get(windowId);
      if (!state || state.paneIndex !== signal.target.paneIndex) continue;
      this.clear(windowId);
      released += 1;
    }
    return released;
  }

  /**
   * True while `windowId` has a live pending-answer signal: not yet cleared
   * and the window still exists. Lazily clears the entry of a vanished window
   * as a side effect of the check.
   */
  isPending(windowId: number): boolean {
    return this.getValidState(windowId) !== undefined;
  }

  /**
   * The `openedAt` (epoch ms) of `windowId`'s live pending-answer signal, or
   * `undefined` if there isn't one — same liveness rules as `isPending()`
   * (not cleared, window still exists). Lets callers (routes.ts)
   * compare a transcript entry's timestamp against the moment the signal opened,
   * to decide whether that entry counts as "newer than the open signal".
   */
  getOpenedAt(windowId: number): number | undefined {
    return this.getValidState(windowId)?.openedAt;
  }

  /**
   * The question carried by `windowId`'s live pending-answer signal, or `undefined` when there
   * is no live signal or the signal never carried content. Same liveness rules as
   * `isPending()`. Lets the chat read path offer an answerable question card instead of the
   * "waiting for an answer" banner.
   */
  getPendingContent(windowId: number): InteractionContent | undefined {
    return this.getValidState(windowId)?.content;
  }

  /** Why `windowId`'s live pending signal has no question content, when that is known. */
  getPendingContentIssue(windowId: number): InteractionContentIssue | undefined {
    return this.getValidState(windowId)?.contentIssue;
  }

  /**
   * Why a digit key cannot answer `windowId`'s live question (the rule `consumePendingAnswer` applies), or
   * null when it can. Undefined when there is no live question content.
   */
  getDigitKeyBlocker(windowId: number): DigitKeyBlocker | null | undefined {
    const content = this.getValidState(windowId)?.content;
    return content === undefined ? undefined : digitKeyBlocker(content);
  }

  /**
   * Claim `windowId`'s pending question for answering. Returns true exactly once per open
   * question, clearing the pending state (and every sibling, like `clear()`) as it does; false
   * leaves the state untouched and the caller (the `answer` window-signal route) turns it into
   * a 409 without sending anything.
   *
   * Every condition an answer depends on is checked *here*, in the same synchronous step that
   * clears the state, because each one is a race the caller cannot close on its own:
   * - `openedAt` must name the question the client was looking at. Between the poll that
   *   rendered the card and the tap, the agent can answer that question and open a different
   *   one; a bare digit would then silently answer the *new* question with a number chosen for
   *   the old one's options.
   * - `paneIndex` must be the pane the signal fired from. The client names its own send target,
   *   and in a multi-pane window that need not be the pane holding the picker — a digit
   *   delivered elsewhere is typed into whatever is running there.
   * - the question must still be the shape a single digit can answer (`isDigitKeyAnswerable`)
   *   and `optionNumber` must index an option that exists. The read route tells the client the
   *   same verdict, but a client is free to ignore it.
   *
   * Consuming before the key is sent, rather than after, is deliberate: the digit answers a
   * modal picker, and a second digit arriving once the picker closed would go straight into the
   * agent's prompt. Everything that can reject the answer is checked before the state is
   * cleared, so a rejected claim never costs the pending question.
   */
  consumePendingAnswer(windowId: number, claim: PendingAnswerClaim): boolean {
    const state = this.getValidState(windowId);
    if (!state) return false;
    if (state.openedAt !== claim.openedAt) return false;
    if (state.paneIndex !== claim.paneIndex) return false;

    const content = state.content;
    if (!content || !isDigitKeyAnswerable(content)) return false;
    if (!Number.isInteger(claim.optionNumber)) return false;
    if (claim.optionNumber < 1 || claim.optionNumber > content.questions[0].options.length) return false;

    this.clear(windowId);
    return true;
  }

  /**
   * Authoritative close: called once the polling read path observes a newer
   * transcript record. Symmetric with recordSignal(): also clears every
   * sibling window ID recorded alongside `windowId` at signal time (same
   * tmux target, different `windows` row), so clearing one clears all of
   * them. Falls back to clearing just `windowId` when it has no live pending
   * entry (siblingIds unknown) — a no-op in that case, same as before this
   * fix.
   */
  clear(windowId: number): void {
    const siblingIds = this.pending.get(windowId)?.siblingIds ?? [windowId];
    for (const id of siblingIds) this.pending.delete(id);
  }

  /** Shared liveness check backing isPending()/getOpenedAt(): validates window existence, lazily clearing a vanished window's entry. */
  private getValidState(windowId: number): PendingState | undefined {
    const state = this.pending.get(windowId);
    if (!state) return undefined;

    if (!this.windowRepo.findById(windowId)) {
      this.pending.delete(windowId);
      return undefined;
    }

    return state;
  }

  /** Drops every entry whose window is gone, so windows nobody reads again do not stay in the map. */
  private sweepVanishedWindows(): void {
    for (const windowId of [...this.pending.keys()]) this.getValidState(windowId);
  }

  /** Resolve the signal to every matching window ID (see recordSignal's doc comment on why more than one row can match). */
  private resolveWindowIds(signal: AgentProgressSignal): number[] {
    const { target } = signal;
    if ('windowId' in target) return [target.windowId];

    if (signal.muxPaneRef && this.paneHandleResolver) {
      const resolved = this.paneHandleResolver.getCached(signal.serverName, asPaneHandle(signal.muxPaneRef));
      if (resolved) return [resolved.windowId];
      if (resolved === undefined) {
        this.paneHandleResolver.warm(signal.serverName, signal.muxPaneRef);
      }
    }

    const windowIds: number[] = [];
    for (const w of this.windowRepo.findAll()) {
      if (!isAgentWindow(w)) continue;
      if (w.serverName !== signal.serverName) continue;

      const { sessionName, windowSpec } = parseWindowTarget(w.tmuxTarget);
      if (sessionName !== target.sessionName) continue;
      if (!windowSpecMatches(windowSpec, target.windowIndex, target.windowName)) continue;

      const paneIndex = extractPaneIndex(windowSpec, target.windowIndex, target.windowName);
      if (paneIndex !== null && paneIndex !== target.paneIndex) continue;

      windowIds.push(w.id);
    }
    return windowIds;
  }
}
