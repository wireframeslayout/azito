import type { IWindowRepository } from '../windows/Window';
import { isAgentWindow } from '../windows/Window';
import { windowSpecMatches } from '../tmux/types';
import { parseWindowTarget } from '../operations/AgentActivityMonitor';
import { asPaneHandle, muxPaneIndex, hasPaneNumber, type MuxPaneIndex } from '@azito/shared';
import type { PaneHandleResolver } from '../operations/PaneHandleResolver';
import { askStepIndex, type AskStep } from './askStep';
import { contentBlocker, isAnswerSet, isCompleteAnswerSet, MAX_DIGIT_KEY_OPTIONS, type DigitKeyBlocker, type InteractionContent, type InteractionContentIssue } from './interactionContent';
import { pickerBlocker, type PickerScreen } from './pickerScreen';

/** How many closed question IDs are remembered, so a transcript that still shows a closed question open does not bring it back. */
const RECENTLY_CLOSED_LIMIT = 64;

/**
 * How many looks at the screen in a row may fail to read the picker before the question stops being shown as the picker read last (the card
 * then only points to the terminal). One failed look is a screen that was being redrawn; a few in a row is a picker that cannot be read.
 */
export const UNREADABLE_LOOKS_LIMIT = 3;

/** What one look at a window's screen found (`WindowInputService.probeQuestionScreen`). */
export type ScreenProbe =
  | { kind: 'shown'; screen: PickerScreen }
  /** Every pane was looked at and none shows a picker. */
  | { kind: 'gone' }
  /** Every pane is a bare shell (the agent finished). */
  | { kind: 'ended' }
  /** A picker is on the screen but could not be read as one, or the screen could not be read. */
  | { kind: 'unreadable' }
  | { kind: 'unknown' };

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
   * The question itself, when the signal source could supply it (PreToolUse hook,
   * `harness/hooks/azito-question.sh`). Optional because the other signal source — the
   * Notification hook — has no access to the tool input and can only report *that* an
   * answer is being waited on. A signal without content still opens the pending state; it
   * just degrades the chat view to the banner instead of a question card.
   */
  content?: InteractionContent;
  /** Why a question signal carries no `content` (reported by the hook, or found invalid by the webhook). */
  contentIssue?: InteractionContentIssue;
  /**
   * Claude Code's `tool_use` ID of the AskUserQuestion call (the PreToolUse hook's `tool_use_id`): the question's identity, the same
   * ID the transcript's `tool_use` and its answering `tool_result` carry. Absent from a hook that does not know it (an older hook, the
   * Notification hook); such a signal cannot be told from another question by identity (the transcript cannot close it), but it can still be answered from the chat once the picker on the screen has been read.
   */
  toolUseId?: string;
}

/** A question read back from the agent's transcript (an AskUserQuestion `tool_use` with no `tool_result` yet) that the caller matched with a picker on the window's screen. */
export interface RecoveredQuestion {
  toolUseId: string;
  /** The question's input as the hook would have sent it; absent when the transcript's input is not a usable AskUserQuestion input (the card is then made from the screen alone). */
  content?: InteractionContent;
  /** The picker on the screen that made the caller take the question up. */
  screen: PickerScreen;
  /**
   * The pane that shows the picker, when the caller could establish it (the window has one pane); null when it cannot be told, which keeps the
   * question terminal-only. It replaces the pane of a banner-only state it upgrades: a signal with no ID names no question, so its pane says nothing about this one.
   */
  paneIndex: number | null;
}

/**
 * The agent made progress in a pane (UserPromptSubmit / Stop / SessionStart hook): whatever question
 * that pane had open is no longer open. Same addressing as an open signal.
 */
export type AgentProgressSignal = Pick<InteractionSignal, 'serverName' | 'target' | 'muxPaneRef' | 'occurredAtMs'>;

interface PendingState {
  /**
   * Which question this state holds: a number from the monitor's counter, new every time a question opens (a signal or a recovery that is not the
   * same question as the one held), kept by a signal for the same question. A result of an `await` (a look at the screen, an answer's reading) is
   * applied only while the state still has the generation it started with, since a question without an ID cannot be told from the next one by identity.
   */
  generation: number;
  /** The hub's time (epoch ms) the question opened; kept by a bare signal for the same question, so the chat card stays the same card. */
  openedAt: number;
  /** The hub's time of the latest signal for this state, a bare one included. `clearUnlessSignaledSince` compares against this. */
  lastSignalAt: number;
  /** The AskUserQuestion call's `tool_use` ID, when the signal carried it. The transcript's `tool_result` with the same ID closes the question; the ID plays no part in whether it can be answered (the screen decides that). */
  toolUseId?: string;
  /** The hook's time of the signal that opened the question (see `InteractionSignal.occurredAtMs`); a progress signal older than it does not close the question. */
  occurredAtMs?: number;
  /** Whether the pane has been seen showing a picker that could be read. Until it is, a screen with no picker only means "not drawn yet" (the PreToolUse hook fires before the picker is drawn): it does not show the question is over. */
  pickerSeen: boolean;
  /**
   * The picker the pane showed at the latest look that read one: what the chat shows and what an answer's fingerprint is taken from. Null before
   * the first such look, and after `UNREADABLE_LOOKS_LIMIT` looks in a row that could not read it (the card then only points to the terminal).
   */
  screen: PickerScreen | null;
  /** The looks in a row, since the picker was last read, that could not read it. */
  unreadableLooks: number;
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
  /** The answer being given to all of its questions (`holdForAnswer`), kept by a signal for the same question. */
  heldBy?: symbol;
  /**
   * The tmux pane index the signal fired from. A window can hold several panes, and only the
   * one the agent is blocked in has a picker open — a digit delivered to any other pane lands
   * in whatever is running there (a shell, a second agent's prompt). Recorded so an answer can
   * be pinned to the pane that actually asked, instead of trusting the pane the client names.
   * Null for a question read back from the transcript whose pane is not known: it is shown, not answerable.
   */
  paneIndex: number | null;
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
  /** 表示していた質問の識別子（pendingQuestion.toolUseId）。いまの質問と一致しなければ回答は成立しない。識別子の無い質問（古いフック）は識別子なしで答える（どちらかだけが無いと成立しない）。 */
  toolUseId?: string;
  /** 数字キー 1 つの回答: 選択肢の番号（1 始まり、= 送出する数字キー）。全部の質問への回答（`answers`）とはどちらか一方。 */
  optionNumber?: number;
  /** 全部の質問への回答: 質問ごとの選択肢の番号（1 始まり）。 */
  answers?: number[][];
  /** 送出先として解決済みのペイン index。シグナル元と一致しなければ回答は成立しない。 */
  paneIndex: number;
}

/** The question a caller looked at the screen for: its generation (`PendingState.generation`) and the pane it was signalled from. */
export interface ObservedQuestion {
  generation: number;
  paneIndex: number;
}

/** `getPendingSnapshot`'s answer. */
export interface PendingSnapshot {
  openedAt: number;
  toolUseId: string | undefined;
  content: InteractionContent | undefined;
  contentIssue: InteractionContentIssue | undefined;
  /** The question's generation (see `PendingState.generation`): what a caller that looks at the screen hands back with the result. */
  generation: number;
  /** The picker the pane showed at the latest look that read one; null when there is none (see `PendingState.screen`). */
  screen: PickerScreen | null;
  /** Why a digit key cannot answer the question, `null` when it can. */
  blocker: DigitKeyBlocker | null;
  /** Whether it is answered for all of its questions at once instead of by one digit. */
  isAnswerSet: boolean;
  /** The pane the question was signalled from (null when not known); the screen look reads it first. */
  paneIndex: number | null;
}

/** What `holdForAnswer` hands back. */
export interface PendingAnswerHold {
  /** Whether the question is still open and held by this answer. */
  isCurrent(): boolean;
  /** The answer was not submitted: the question can be answered again. */
  release(): void;
  /** The answer was submitted: the question is over. */
  close(): void;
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
/** The `.N` of a stored target: tmux's own pane number, never an ordinal. */
function extractPaneIndex(windowSpec: string, windowIndex: number, windowName: string): MuxPaneIndex | null {
  const specMatchesWindow = (spec: string): boolean =>
    spec !== '' && (/^\d+$/.test(spec) ? spec === String(windowIndex) : spec === windowName);
  if (specMatchesWindow(windowSpec)) return null;
  const m = windowSpec.match(/\.(\d+)$/);
  if (!m) return null;
  const stripped = windowSpec.slice(0, -m[0].length);
  return specMatchesWindow(stripped) ? muxPaneIndex(parseInt(m[1], 10)) : null;
}

/** Why the panel on the screen cannot be answered as a set: it is not one of the questions the hook reported, or something was put in its free input. */
function answerSetBlocker(content: InteractionContent, step: AskStep): DigitKeyBlocker | null {
  if (askStepIndex(step, content) === null) return 'screen_unreadable';
  return step.kind === 'question' && !step.isFreeInputEmpty ? 'cursor_on_free_input' : null;
}

/** Whether the question is answered as a set now (`isAnswerSet`, on the panel that takes the sequence of keys). */
function answersAsSet(state: PendingState): boolean {
  return state.toolUseId !== undefined && state.content !== undefined && isAnswerSet(state.content) && state.screen?.step !== undefined;
}

/**
 * Why a digit key cannot answer `state`'s question: its pane is not known, what the hook sent rules it out, or the picker the screen showed last
 * is not a plain single-select one (or has not been read at all). Whether the picker is on the screen when the key is sent is checked then,
 * against the fingerprint the chat holds (`WindowInputService.verifyAnswerScreen`).
 */
function questionBlocker(state: PendingState): DigitKeyBlocker | null {
  if (state.paneIndex === null) return 'pane_unknown';
  if (state.content !== undefined && answersAsSet(state) && state.screen?.step) return answerSetBlocker(state.content, state.screen.step);
  // Which picker it is (and so whether it takes a set) is known once the screen has been read.
  if (state.content !== undefined && state.toolUseId !== undefined && isAnswerSet(state.content) && !state.screen) return 'screen_unreadable';
  const vetoed = state.content === undefined ? null : contentBlocker(state.content);
  if (vetoed) return vetoed;
  const { screen } = state;
  if (!screen) return 'screen_unreadable';
  return pickerBlocker(screen);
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
 * - the transcript shows the answer: a `tool_result` carrying the question's `tool_use` ID (the polling read path calls `closeQuestion()`;
 *   see modules/transcripts/routes.ts). Identity, not a position or a time: neither the agent host's clock nor how far the file was read says
 *   whether *this* question was answered
 * - the agent made progress in the same pane (`releaseOnAgentProgress`: UserPromptSubmit, Stop,
 *   SessionStart hooks), which also covers a question that was cancelled or whose transcript
 *   entry never arrives. A signal that happened (by the hook's own clock) before the question opened does
 *   not close it: hooks post in the background, so it can arrive late
 * - the agent's pane fell back to a bare shell (the agent died without a Stop; `AgentActivityMonitor` notices,
 *   `app/wiring.ts` calls `clearUnlessSignaledSince` with the time the look was taken, so a question opened after it stays)
 * - the pane no longer shows the picker, which had been seen, when an answer is sent (`closeIfPickerSeen`)
 * - the window disappearing from the `windows` table (checked on read, and swept on every open
 *   signal so the map cannot keep windows that no one reads again)
 * - a newer open signal for the same window that names another question (another ID), which replaces it. A signal without an ID never
 *   replaces a question that has one: it only counts as a signal (`lastSignalAt`)
 */
export class InteractionMonitor {
  private pending = new Map<number, PendingState>();
  private lastGeneration = 0;
  private recentlyClosed = new Set<string>();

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

    for (const windowId of windowIds) this.recordForWindow(windowId, windowIds, signal);
    return windowIds.length;
  }

  /**
   * One window's share of `recordSignal`. A signal naming a question (content or why it has none) replaces the pane's state; a bare
   * one is a reminder of the question already open there and keeps it. Identity decides what may be replaced or kept:
   * - a signal with a `toolUseId` is that question; the same ID again refreshes it (and gives a question read back from the transcript
   *   its pane), another ID replaces it
   * - a signal without one never replaces or inherits a question that has an ID (that would put the old question's identity, and so
   *   the old card's answer, on whatever question it announces); it only refreshes `lastSignalAt`
   */
  private recordForWindow(windowId: number, siblingIds: number[], signal: InteractionSignal): void {
    const existing = this.getValidState(windowId);
    const namesQuestion = signal.content !== undefined || signal.contentIssue !== undefined;
    const sameQuestion = existing !== undefined && signal.toolUseId !== undefined && existing.toolUseId === signal.toolUseId;
    if (existing?.toolUseId !== undefined && signal.toolUseId === undefined) {
      existing.lastSignalAt = signal.timestamp;
      return;
    }
    const reminder = !namesQuestion && signal.toolUseId === undefined && existing?.paneIndex === signal.target.paneIndex ? existing : undefined;
    const kept = sameQuestion ? existing : reminder;
    this.pending.set(windowId, {
      generation: kept?.generation ?? this.nextGeneration(),
      openedAt: kept?.openedAt ?? signal.timestamp,
      lastSignalAt: signal.timestamp,
      occurredAtMs: kept?.occurredAtMs ?? signal.occurredAtMs,
      pickerSeen: kept?.pickerSeen ?? false,
      screen: kept?.screen ?? null,
      unreadableLooks: kept?.unreadableLooks ?? 0,
      toolUseId: signal.toolUseId,
      siblingIds,
      paneIndex: signal.target.paneIndex,
      content: namesQuestion ? signal.content : kept?.content,
      contentIssue: namesQuestion ? signal.contentIssue : kept?.contentIssue,
      heldBy: kept?.heldBy,
    });
  }

  /**
   * A question the agent's transcript shows open (no `tool_result` yet) while the monitor knows none for the window, e.g. after a hub
   * restart or a lost signal. The caller has checked that the pane still shows the picker. A question already closed here (answered from
   * the chat, ended by a progress signal) is not brought back, and one the monitor has under another ID is left alone. A banner-only state
   * (a signal with no ID) is upgraded in place: it gains the ID, content and the pane the picker was found in. Returns whether a state was recorded.
   */
  recordRecoveredQuestion(windowId: number, recovered: RecoveredQuestion, now: number): boolean {
    if (this.recentlyClosed.has(recovered.toolUseId)) return false;
    const existing = this.getValidState(windowId);
    if (existing?.toolUseId !== undefined) return false;
    this.pending.set(windowId, {
      generation: this.nextGeneration(),
      openedAt: existing?.openedAt ?? now,
      lastSignalAt: now,
      occurredAtMs: existing?.occurredAtMs,
      pickerSeen: true,
      screen: recovered.screen,
      unreadableLooks: 0,
      toolUseId: recovered.toolUseId,
      siblingIds: existing?.siblingIds ?? [windowId],
      paneIndex: recovered.paneIndex,
      content: recovered.content,
      contentIssue: undefined,
    });
    return true;
  }

  /**
   * Close the question `toolUseId` names (the transcript answered it, or shows another question open instead). A different question
   * is left alone. Returns whether it closed.
   */
  closeQuestion(windowId: number, toolUseId: string): boolean {
    const state = this.getValidState(windowId);
    if (!state || state.toolUseId !== toolUseId) return false;
    this.clear(windowId);
    return true;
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
      if (!state || (state.paneIndex !== null && state.paneIndex !== signal.target.paneIndex)) continue;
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
   * - `openedAt` (epoch ms) is when the hub first heard of the question; `toolUseId` is the question's identity, which the chat sends back with its answer.
   * - `content` is the question when the signal carried one, which lets the chat offer a question card instead of the
   *   "waiting for an answer" banner; `contentIssue` says why it has none, when that is known.
   * - `blocker` is why a digit key cannot answer that question (the rule `claimPendingAnswer` applies), `null` when it can;
   *   A question whose pane is not known, or whose picker the screen has not shown in a readable, plain single-select form, can only be answered in the terminal.
   */
  getPendingSnapshot(windowId: number): PendingSnapshot | undefined {
    const state = this.getValidState(windowId);
    if (!state) return undefined;
    return {
      openedAt: state.openedAt,
      toolUseId: state.toolUseId,
      content: state.content,
      contentIssue: state.contentIssue,
      generation: state.generation,
      screen: state.screen,
      blocker: questionBlocker(state),
      isAnswerSet: answersAsSet(state),
      paneIndex: state.paneIndex,
    };
  }

  /**
   * Whether a question the agent asked is open: one a hook named. A bare signal alone does not say so, since Claude Code also
   * sends it when it has only been idle for a while; what else waits for the user is on the screen.
   */
  hasNamedQuestion(windowId: number): boolean {
    const state = this.getValidState(windowId);
    return state !== undefined && (state.toolUseId !== undefined || state.content !== undefined || state.contentIssue !== undefined);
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

  /** Records that the pane was seen showing the picker of the question `observed` names. A different question (generation) or pane is left alone. Returns whether it was recorded. */
  notePickerSeen(windowId: number, observed: ObservedQuestion): boolean {
    const state = this.getValidState(windowId);
    if (!state || state.generation !== observed.generation || state.paneIndex !== observed.paneIndex) return false;
    state.pickerSeen = true;
    return true;
  }

  /**
   * The pane no longer shows the picker of the question `observed` names (nothing was sent): close it, but only once its picker has been seen.
   * A question whose picker was never seen may simply not be drawn yet (the PreToolUse hook fires first), so it is kept and nothing is
   * remembered as closed. `closed`: closed. `not_seen`: kept, the answer can be tried again. `not_current`: another question (generation) or pane,
   * left alone.
   */
  closeIfPickerSeen(windowId: number, observed: ObservedQuestion): 'closed' | 'not_seen' | 'not_current' {
    const state = this.getValidState(windowId);
    if (!state || state.generation !== observed.generation || state.paneIndex !== observed.paneIndex) return 'not_current';
    if (!state.pickerSeen) return 'not_seen';
    this.clear(windowId);
    return 'closed';
  }

  /**
   * What a look at the window's screen found (`ScreenProbe`) about the question of `generation` (the one the look started for; a question that
   * opened since, with or without an ID, is another generation and is left alone). `shown`: a picker was read from the pane, which becomes the one the chat shows, and the question's picker has been seen. `gone`: no
   * picker is on screen in any pane; that closes the question once a picker has been seen, and before that only means it is not drawn yet.
   * `ended`: every pane is certainly a bare shell (the agent finished, with no Stop reaching the hub): the question closes whether or not a picker
   * was seen. `unreadable` / `unknown` close nothing, but `UNREADABLE_LOOKS_LIMIT` of them in a row drop the picker read last, so the card
   * stops offering what can no longer be read. Time alone never closes a question. A different question is left alone. Returns whether it closed.
   */
  applyScreenProbe(windowId: number, generation: number, probe: ScreenProbe): boolean {
    const state = this.getValidState(windowId);
    if (!state || state.generation !== generation) return false;
    if (probe.kind === 'shown') {
      state.pickerSeen = true;
      state.screen = probe.screen;
      state.unreadableLooks = 0;
      return false;
    }
    if (probe.kind === 'unreadable' || probe.kind === 'unknown') {
      state.unreadableLooks += 1;
      if (state.unreadableLooks >= UNREADABLE_LOOKS_LIMIT) state.screen = null;
      return false;
    }
    if (probe.kind === 'gone' && !state.pickerSeen) {
      state.screen = null;
      return false;
    }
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
   * - `toolUseId` must be the ID of the question the client was looking at. Between the poll that
   *   rendered the card and the tap, the agent can answer that question and open a different
   *   one; a bare digit would then silently answer the *new* question with a number chosen for
   *   the old one's options. A question without an ID is claimed without one (the ID of both sides must be the same, absent or not).
   * - `paneIndex` must be the pane the signal fired from (a question whose pane is unknown is not claimable). The client names its own send target,
   *   and in a multi-pane window that need not be the pane holding the picker — a digit
   *   delivered elsewhere is typed into whatever is running there.
   * - the question must be the one whose screen the caller checked (`generation`, taken when the check started): a question that opened since
   *   (with or without an ID; two questions without one cannot be told apart by ID) is another generation and is not taken.
   * - the question must still be one a single digit can answer (`questionBlocker` is null; a picker not read yet is left to the check of the
   *   screen that follows) and `optionNumber` must be a digit key. The read route tells the client the same verdict, but a client is free to
   *   ignore it. Which options exist is decided by the picker on the screen when the key is sent.
   *
   * Claiming before the key is sent, rather than after, is deliberate: the digit answers a
   * modal picker, and a second digit arriving once the picker closed would go straight into the
   * agent's prompt. Everything that can reject the answer is checked before the state is
   * cleared, so a rejected claim never costs the pending question.
   */
  claimPendingAnswer(windowId: number, claim: PendingAnswerClaim, generation: number): PendingAnswerTicket | null {
    const state = this.claimableState(windowId, claim);
    if (!state || state.generation !== generation) return null;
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
   * Holds `windowId`'s question while all of its questions are answered by a sequence of keys; null when `claim` cannot be taken (the checks of
   * `claimPendingAnswer`) or another answer holds it. Unlike a single digit, which is over once it is sent, the sequence takes seconds: the question stays
   * open and known meanwhile, so a repeated signal does not open it anew, and another question, or its end, ends the hold.
   */
  holdForAnswer(windowId: number, claim: PendingAnswerClaim & { answers: number[][] }, generation: number): PendingAnswerHold | null {
    const state = this.claimableState(windowId, claim);
    if (!state || state.generation !== generation) return null;
    const holder = Symbol('answer');
    const { siblingIds } = state;
    const held = (): PendingState[] => siblingIds.flatMap((id) => {
      const sibling = this.pending.get(id);
      return sibling?.heldBy === holder ? [sibling] : [];
    });
    for (const id of siblingIds) {
      const sibling = this.pending.get(id);
      if (sibling && sibling.toolUseId === state.toolUseId) sibling.heldBy = holder;
    }
    const isCurrent = (): boolean => this.getValidState(windowId)?.heldBy === holder;
    return {
      isCurrent,
      release: () => { for (const sibling of held()) delete sibling.heldBy; },
      close: () => { if (isCurrent()) this.clear(windowId); },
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
    const state = this.pending.get(windowId);
    if (state?.toolUseId !== undefined) this.rememberClosed(state.toolUseId);
    for (const id of state?.siblingIds ?? [windowId]) this.pending.delete(id);
  }

  private nextGeneration(): number {
    this.lastGeneration += 1;
    return this.lastGeneration;
  }

  private rememberClosed(toolUseId: string): void {
    this.recentlyClosed.add(toolUseId);
    if (this.recentlyClosed.size > RECENTLY_CLOSED_LIMIT) this.recentlyClosed.delete(this.recentlyClosed.values().next().value as string);
  }

  /** The live state `claim` would take, or undefined: the checks `claimPendingAnswer` documents. */
  private claimableState(windowId: number, claim: PendingAnswerClaim): PendingState | undefined {
    const state = this.getValidState(windowId);
    if (!state) return undefined;
    if (state.toolUseId !== claim.toolUseId || state.heldBy !== undefined) return undefined;
    if (state.paneIndex === null || state.paneIndex !== claim.paneIndex) return undefined;

    // The picker on the screen is checked when the key is sent (against the fingerprint the chat holds), so a picker not read yet here is no reason to refuse.
    const blocker = questionBlocker(state);
    if (blocker !== null && blocker !== 'screen_unreadable') return undefined;
    // One digit never answers a set, whatever the screen was last seen to show.
    if (state.content !== undefined && isAnswerSet(state.content)) {
      return blocker === null && answersAsSet(state) && claim.answers !== undefined && isCompleteAnswerSet(state.content, claim.answers) ? state : undefined;
    }
    if (claim.optionNumber === undefined || !Number.isInteger(claim.optionNumber) || claim.optionNumber < 1 || claim.optionNumber > MAX_DIGIT_KEY_OPTIONS) return undefined;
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
      if (paneIndex !== null && !hasPaneNumber({ index: target.paneIndex }, paneIndex)) continue;

      windowIds.push(w.id);
    }
    return windowIds;
  }
}
