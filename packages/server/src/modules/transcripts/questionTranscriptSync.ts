import type { InteractionMonitor, PendingSnapshot } from '../notifications/InteractionMonitor';
import { interactionContentFromToolInput } from '../notifications/interactionContent';
import type { SessionTailState } from './sources/TranscriptSource';
import type { WindowInputService } from './WindowInputService';

/** How often one window's transcript is looked at for a question the hub has not heard of (the screen is read each time one is found). */
const RECOVERY_INTERVAL_MS = 10_000;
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
}

/**
 * Brings the monitor's question for `windowId` in line with what the agent's transcript says, by the question's identity (the
 * AskUserQuestion `tool_use` ID), and returns the question as it stands afterwards.
 * - the question the monitor holds has its `tool_result` in the transcript: it was answered, so it is closed
 * - the transcript shows another question open: the monitor's is old, so it is closed
 * - the monitor holds no identified question and the transcript shows one open (a hub restart, a lost signal): it is taken up, once the
 *   window's screen still shows a picker, so a question the agent abandoned is not brought back. It is answerable only when the
 *   window has one pane (see `WindowInputService.findQuestionPicker`).
 * A tail that does not say (an older agent, another agent type) changes nothing. `wantsRecovery` is the throttle's verdict.
 */
export async function syncQuestionWithTranscript(
  deps: QuestionSyncDeps,
  windowId: number,
  tail: SessionTailState,
  pending: PendingSnapshot | undefined,
  wantsRecovery: boolean,
): Promise<PendingSnapshot | undefined> {
  const questions = tail.askUserQuestions;
  if (!questions) return pending;
  const { interactionMonitor, windowInputService, now } = deps;

  let current = pending;
  if (current?.toolUseId !== undefined) {
    const answered = questions.answeredIds.includes(current.toolUseId);
    const replaced = questions.open !== null && questions.open.toolUseId !== current.toolUseId;
    if (!answered && !replaced) return current;
    interactionMonitor.closeQuestion(windowId, current.toolUseId);
    current = undefined;
  }
  if (!wantsRecovery || !questions.open) return current;

  const content = interactionContentFromToolInput(questions.open.input);
  if (!content) return current;
  const lookup = await windowInputService.findQuestionPicker(windowId);
  if (lookup === 'window_not_found' || lookup.kind === 'absent') return current;
  interactionMonitor.recordRecoveredQuestion(windowId, { toolUseId: questions.open.toolUseId, content, paneIndex: lookup.paneIndex }, now());
  return interactionMonitor.getPendingSnapshot(windowId);
}
