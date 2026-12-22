import type { InteractionMonitor, PendingSnapshot } from '../notifications/InteractionMonitor';
import { interactionContentFromToolInput } from '../notifications/interactionContent';
import type { SessionTailState } from './sources/TranscriptSource';
import type { WindowInputService } from './WindowInputService';
import type { Window } from '../windows/Window';
import type { AskUserQuestionTail } from './sources/TranscriptSource';

/** How often one window's transcript is looked at for a question the hub has not heard of (the screen is read each time one is found). */
const RECOVERY_INTERVAL_MS = 10_000;
/**
 * A question the hub has held for less than this is not closed because the transcript shows other questions open and not it: Claude Code's
 * write of the call's line can trail the hook that announced it, and the older (abandoned) calls would then be all the transcript shows.
 */
const REPLACED_GRACE_MS = 5000;

/** Windows remembered by the throttle; the oldest is dropped beyond it. */
const MAX_THROTTLED_WINDOWS = 256;

/** At most one recovery attempt per window per interval. */
export class RecoveryThrottle {
  private readonly lastAttemptAt = new Map<number, number>();

  tryAcquire(windowId: number, now: number): boolean {
    const last = this.lastAttemptAt.get(windowId);
    if (last !== undefined && now - last < RECOVERY_INTERVAL_MS) return false;
    this.lastAttemptAt.delete(windowId);
    this.lastAttemptAt.set(windowId, now);
    if (this.lastAttemptAt.size > MAX_THROTTLED_WINDOWS) this.lastAttemptAt.delete(this.lastAttemptAt.keys().next().value as number);
    return true;
  }
}

export interface QuestionSyncDeps {
  interactionMonitor: InteractionMonitor;
  windowInputService: WindowInputService;
  now: () => number;
  /** Whether `sessionId` is the conversation `window` is in now (the one its own agent writes). A transcript of another conversation says nothing about the window's question. */
  isWindowSession: (window: Window, sessionId: string) => Promise<boolean>;
}

/** Whether the transcript ends the question the monitor holds (`toolUseId` is its ID): it has its `tool_result`, or other questions wait and it is not among them. */
function transcriptClosesQuestion(held: PendingSnapshot & { toolUseId: string }, questions: AskUserQuestionTail, now: number): boolean {
  if (questions.answeredIds.includes(held.toolUseId)) return true;
  if (questions.unanswered.length === 0 || questions.unanswered.some((call) => call.toolUseId === held.toolUseId)) return false;
  return now - held.openedAt > REPLACED_GRACE_MS;
}

/**
 * Brings the monitor's question for `window` in line with what the agent's transcript (conversation `sessionId`) says, by the question's
 * identity (the AskUserQuestion `tool_use` ID), and returns the question as it stands afterwards. Nothing changes unless `sessionId` is the
 * conversation the window is in now.
 * - the question the monitor holds has its `tool_result` in the transcript: it was answered, so it is closed
 * - the transcript shows other questions waiting and not the held one: the held one is old, so it is closed. While the held ID is among
 *   the waiting calls it stays, whatever else is waiting (the model can ask several in one message; they run one after another)
 * - the monitor holds no identified question and the transcript shows some waiting: the one whose picker is on the window's screen
 *   (same question text and options) is taken up, so a question the agent abandoned, or another waiting one, is not brought back. It is
 *   answerable only when the window has one pane (see `WindowInputService.findQuestionPicker`).
 * A tail that does not say (an older agent, another agent type) changes nothing. `wantsRecovery` is the throttle's verdict.
 */
export async function syncQuestionWithTranscript(
  deps: QuestionSyncDeps,
  window: Window,
  sessionId: string,
  tail: SessionTailState,
  pending: PendingSnapshot | undefined,
  wantsRecovery: boolean,
): Promise<PendingSnapshot | undefined> {
  const questions = tail.askUserQuestions;
  if (!questions) return pending;
  const { interactionMonitor, windowInputService, now } = deps;
  let inSession: boolean | undefined;
  const isInSession = async (): Promise<boolean> => (inSession ??= await deps.isWindowSession(window, sessionId));

  let current = pending;
  if (current?.toolUseId !== undefined) {
    if (!transcriptClosesQuestion({ ...current, toolUseId: current.toolUseId }, questions, now()) || !(await isInSession())) return current;
    interactionMonitor.closeQuestion(window.id, current.toolUseId);
    current = undefined;
  }
  if (!wantsRecovery) return current;

  const candidates = questions.unanswered.flatMap((call) => {
    const content = interactionContentFromToolInput(call.input);
    return content ? [{ toolUseId: call.toolUseId, content }] : [];
  });
  if (candidates.length === 0 || !(await isInSession())) return current;
  const lookup = await windowInputService.findQuestionPicker(window.id, candidates.map((candidate) => candidate.content));
  if (lookup === 'window_not_found' || lookup.kind === 'absent') return current;
  const matched = candidates[lookup.matchIndex];
  interactionMonitor.recordRecoveredQuestion(window.id, { ...matched, paneIndex: lookup.paneIndex }, now());
  return interactionMonitor.getPendingSnapshot(window.id);
}
