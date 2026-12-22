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
  /**
   * When the hook fired, in epoch ms of the host it ran on (the hook's own clock, not the hub's). Hooks post in the
   * background, so a signal can reach the hub after a later one; compared only with another hook's time from the same
   * host (`AgentProgressSignal.occurredAtMs`). Absent from a hook older than this field.
   */
  occurredAtMs?: number;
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
export type AgentProgressSignal = Pick<InteractionSignal, 'serverName' | 'target' | 'muxPaneRef' | 'occurredAtMs'>;

/** Where in a session's transcript the question was first seen, as the read route's `nextOffset` (the same position the chat polls with). */
export interface TranscriptMark {
  sessionId: string;
  offset: number;
}

interface PendingState {
  /** The hub's time (epoch ms) the question opened; kept by a bare signal for the same question, so the chat card stays the same card. */
  openedAt: number;
  /** The hub's time of the latest signal for this state, a bare one included. `clearUnlessSignaledSince` compares against this. */
  lastSignalAt: number;
  /** The transcript position when the question was first seen in the read path; entries past it are the question's answer. Unset until a poll sees it. */
  transcriptMark?: TranscriptMark;
  /** The hook's time of the signal that opened the question (see `InteractionSignal.occurredAtMs`); a progress signal older than it does not close the question. */
  occurredAtMs?: number;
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

/** `claimPendingAnswer` の判定材料（呼び出し側が渡す「いま回答しようとしている対象」）。 */
export interface PendingAnswerClaim {
  /** 表示していた質問の世代識別子（pendingQuestion.openedAt）。 */
  openedAt: number;
  /** 選択肢の番号（1 始まり、= 送出する数字キー）。 */
  optionNumber: number;
  /** 送出先として解決済みのペイン index。シグナル元と一致しなければ回答は成立しない。 */
  paneIndex: number;
}

/** `getPendingSnapshot`'s answer. */
export interface PendingSnapshot {
  openedAt: number;
  content: InteractionContent | undefined;
  contentIssue: InteractionContentIssue | undefined;
  blocker: DigitKeyBlocker | null | undefined;
  transcriptMark: TranscriptMark | undefined;
}

/** What `claimPendingAnswer` hands back: the question was taken, and `restore()` gives it back (the key was not sent). */
export interface PendingAnswerTicket {
  restore(): void;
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
 * - the chat answered it (`claimPendingAnswer`)
 * - the transcript moved past where it stood when the question was first seen (`recordTranscriptMark`; the polling
 *   read path calls `clear()`; the answer's tool_result is such an entry — see modules/transcripts/routes.ts). A position,
 *   not a time: the entries carry the agent host's clock, the question the hub's
 * - the agent made progress in the same pane (`releaseOnAgentProgress`: UserPromptSubmit, Stop,
 *   SessionStart hooks), which also covers a question that was cancelled or whose transcript
 *   entry never arrives. A signal that happened (by the hook's own clock) before the question opened does
 *   not close it: hooks post in the background, so it can arrive late
 * - the agent's pane fell back to a bare shell (the agent died without a Stop; `AgentActivityMonitor` notices,
 *   `app/wiring.ts` calls `clearUnlessSignaledSince` with the time the look was taken, so a question opened after it stays)
 * - the pane no longer shows the picker when an answer is sent (`closeIfCurrent`)
 * - the window disappearing from the `windows` table (checked on read, and swept on every open
 *   signal so the map cannot keep windows that no one reads again)
 * - a newer open signal for the same window that names a question, which replaces it (a bare one keeps the question as it was)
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
      // A bare signal for the pane that already has a question open is a reminder of that question, so it keeps its
      // identity (`openedAt`, the transcript mark); a signal that names a question replaces it.
      const namesQuestion = signal.content !== undefined || signal.contentIssue !== undefined;
      const existing = this.getValidState(windowId);
      const previous = !namesQuestion && existing?.paneIndex === signal.target.paneIndex ? existing : undefined;
      this.pending.set(windowId, {
        openedAt: previous?.openedAt ?? signal.timestamp,
        lastSignalAt: signal.timestamp,
        transcriptMark: previous?.transcriptMark,
        occurredAtMs: previous?.occurredAtMs ?? signal.occurredAtMs,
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
   * that asked releases it: a split pane's Stop must not close the first pane's picker. A signal that
   * happened before the question opened (hooks post in the background, so it can arrive after it) does not
   * release it; both times are the hooks' own, from the same host. A signal or a question without a time
   * (a hook older than the field) releases as it always did. Returns the number of windows released.
   */
  releaseOnAgentProgress(signal: AgentProgressSignal): number {
    if (this.pending.size === 0) return 0;
    let released = 0;
    for (const windowId of this.resolveWindowIds(signal)) {
      const state = this.pending.get(windowId);
      if (!state || state.paneIndex !== signal.target.paneIndex) continue;
      if (signal.occurredAtMs !== undefined && state.occurredAtMs !== undefined && signal.occurredAtMs < state.occurredAtMs) continue;
      this.clear(windowId);
      released += 1;
    }
    return released;
  }

  /**
   * One consistent look at `windowId`'s live pending-answer signal (not cleared, window still exists; a vanished
   * window's entry is dropped as a side effect), or `undefined` when there is none. The read route takes this once per
   * poll instead of asking field by field, so what it reports belongs to a single moment.
   * - `openedAt` (epoch ms) lets the caller compare a transcript entry's time against the moment the signal opened.
   * - `content` is the question when the signal carried one, which lets the chat offer a question card instead of the
   *   "waiting for an answer" banner; `contentIssue` says why it has none, when that is known.
   * - `blocker` is why a digit key cannot answer that question (the rule `claimPendingAnswer` applies), `null` when it can;
   *   undefined without content.
   */
  getPendingSnapshot(windowId: number): PendingSnapshot | undefined {
    const state = this.getValidState(windowId);
    if (!state) return undefined;
    return {
      openedAt: state.openedAt,
      content: state.content,
      contentIssue: state.contentIssue,
      blocker: state.content === undefined ? undefined : digitKeyBlocker(state.content),
      transcriptMark: state.transcriptMark,
    };
  }

  /**
   * Remember where the transcript stood when the question `openedAt` was first seen as open. Only the first call for a
   * question counts, and a call for a question that has been replaced is ignored. The read path closes the question once the
   * transcript moves past this position (see `handleReadSession`), so no clock of the agent's host is involved.
   */
  recordTranscriptMark(windowId: number, openedAt: number, mark: TranscriptMark): void {
    const state = this.getValidState(windowId);
    if (state && state.openedAt === openedAt && state.transcriptMark === undefined) state.transcriptMark = mark;
  }

  /**
   * Close the question when it was last signalled before `observedAt` (the hub's time at which the caller took the observation
   * that says the agent is gone). A question that opened, or was reminded of, after the observation is a newer one and stays.
   * Returns whether it closed.
   */
  clearUnlessSignaledSince(windowId: number, observedAt: number): boolean {
    const state = this.getValidState(windowId);
    if (!state || state.lastSignalAt >= observedAt) return false;
    this.clear(windowId);
    return true;
  }

  /**
   * Close the question `claim` names because the pane no longer shows it (nothing was sent). A different question (newer
   * `openedAt`) or another pane is left alone. Returns whether it closed.
   */
  closeIfCurrent(windowId: number, claim: Pick<PendingAnswerClaim, 'openedAt' | 'paneIndex'>): boolean {
    const state = this.getValidState(windowId);
    if (!state || state.openedAt !== claim.openedAt || state.paneIndex !== claim.paneIndex) return false;
    this.clear(windowId);
    return true;
  }

  /**
   * Whether `claimPendingAnswer` would take this claim right now, without taking it. The answer route asks first, so a
   * stale claim is turned away before the pane's screen is read.
   */
  isAnswerClaimable(windowId: number, claim: PendingAnswerClaim): boolean {
    return this.claimableState(windowId, claim) !== undefined;
  }

  /**
   * Claim `windowId`'s pending question for answering. Returns a ticket exactly once per open question, clearing the
   * pending state (and every sibling, like `clear()`) as it does; `null` leaves the state untouched and the caller (the
   * `answer` window-signal route) turns it into a 409 without sending anything. The ticket's `restore()` puts the
   * question back when the key could not be sent after all.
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
   * Claiming before the key is sent, rather than after, is deliberate: the digit answers a
   * modal picker, and a second digit arriving once the picker closed would go straight into the
   * agent's prompt. Everything that can reject the answer is checked before the state is
   * cleared, so a rejected claim never costs the pending question.
   */
  claimPendingAnswer(windowId: number, claim: PendingAnswerClaim): PendingAnswerTicket | null {
    const state = this.claimableState(windowId, claim);
    if (!state) return null;
    const siblingIds = state.siblingIds;
    const taken = siblingIds.flatMap((id): Array<[number, PendingState]> => {
      const sibling = this.pending.get(id);
      return sibling ? [[id, sibling]] : [];
    });
    this.clear(windowId);
    return {
      restore: () => {
        for (const [id, previous] of taken) if (!this.pending.has(id)) this.pending.set(id, previous);
      },
    };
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

  /** The live state `claim` would take, or undefined: the checks `claimPendingAnswer` documents. */
  private claimableState(windowId: number, claim: PendingAnswerClaim): PendingState | undefined {
    const state = this.getValidState(windowId);
    if (!state) return undefined;
    if (state.openedAt !== claim.openedAt) return undefined;
    if (state.paneIndex !== claim.paneIndex) return undefined;

    const content = state.content;
    if (!content || !isDigitKeyAnswerable(content)) return undefined;
    if (!Number.isInteger(claim.optionNumber)) return undefined;
    if (claim.optionNumber < 1 || claim.optionNumber > content.questions[0].options.length) return undefined;
    return state;
  }

  /** Shared liveness check behind `getPendingSnapshot()`: validates window existence, lazily clearing a vanished window's entry. */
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
