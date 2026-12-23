import type { InteractionMonitor, PendingSnapshot } from '../notifications/InteractionMonitor';
import { interactionContentFromToolInput } from '../notifications/interactionContent';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { CommandError } from '../../shared/exec/commandSpec';
import type { SessionTailState } from './sources/TranscriptSource';
import type { WindowInputService } from './WindowInputService';
import type { Window } from '../windows/Window';
import type { AskUserQuestionTail } from './sources/TranscriptSource';

/** How often one window's transcript is looked at for a question the hub has not heard of (the screen is read each time one is found). */
const RECOVERY_INTERVAL_MS = 10_000;
/** Windows remembered by the throttle; the oldest is dropped beyond it. */
const MAX_THROTTLED_WINDOWS = 256;

/** How often the window of a question the hub holds is looked at (the picker is read each time): short enough that a card whose picker is not drawn yet does not wait long. */
const SCREEN_WATCH_INTERVAL_MS = 4000;

/** At most one attempt per window per interval. */
export class RecoveryThrottle {
  private readonly lastAttemptAt = new Map<number, number>();

  constructor(private readonly intervalMs: number = RECOVERY_INTERVAL_MS) {}

  tryAcquire(windowId: number, now: number): boolean {
    const last = this.lastAttemptAt.get(windowId);
    if (last !== undefined && now - last < this.intervalMs) return false;
    this.lastAttemptAt.delete(windowId);
    this.lastAttemptAt.set(windowId, now);
    if (this.lastAttemptAt.size > MAX_THROTTLED_WINDOWS) this.lastAttemptAt.delete(this.lastAttemptAt.keys().next().value as number);
    return true;
  }
}

/** The throttle of the look at the screen for a question the hub holds. */
export function createScreenWatchThrottle(): RecoveryThrottle {
  return new RecoveryThrottle(SCREEN_WATCH_INTERVAL_MS);
}

export interface QuestionSyncDeps {
  interactionMonitor: InteractionMonitor;
  windowInputService: WindowInputService;
  now: () => number;
  /** Where a screen look that failed is recorded (the look is then "unknown" and the conversation is still returned). */
  warn: (context: Record<string, unknown>, message: string) => void;
  /** Whether `sessionId` is the conversation `window` is in now (the one its own agent writes). A transcript of another conversation says nothing about the window's question. */
  isWindowSession: (window: Window, sessionId: string) => Promise<boolean>;
}

/** The failures a look at a pane's screen can have in the ordinary course: the mux or the agent host is unreachable, or a command on it failed. Anything else is a bug and propagates. */
function isScreenLookFailure(err: unknown): boolean {
  return err instanceof MuxDriverUnavailableError || err instanceof AgentUnreachableError || err instanceof CommandError;
}

/** Runs a look at the window's screen; an expected failure is logged and gives `fallback` (the look found nothing), so the conversation read still succeeds. */
async function lookAtScreen<T>(deps: Pick<QuestionSyncDeps, 'warn'>, windowId: number, look: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await look();
  } catch (err) {
    if (!isScreenLookFailure(err)) throw err;
    deps.warn({ windowId, err }, 'question screen look failed');
    return fallback;
  }
}

/**
 * Whether the transcript ends the question the monitor holds (`toolUseId` is its ID): it has its `tool_result`. Absence from a list is not an
 * end: the call may be outside the part of the file that was read (`held: 'unknown'` says so), or the list may have been cut short, and a
 * question that is still open on the screen must not be closed for that. Only what the transcript says of the held ID itself counts.
 */
function transcriptClosesQuestion(held: PendingSnapshot & { toolUseId: string }, questions: AskUserQuestionTail): boolean {
  return questions.answeredIds.includes(held.toolUseId) || questions.held === 'answered';
}

/**
 * Brings the monitor's question for `window` in line with what the agent's transcript (conversation `sessionId`) says, by the question's
 * identity (the AskUserQuestion `tool_use` ID), and returns the question as it stands afterwards. Nothing changes unless `sessionId` is the
 * conversation the window is in now.
 * - the question the monitor holds has its `tool_result` in the transcript: it was answered, so it is closed
 * - the monitor holds no identified question, the transcript shows exactly one call waiting (a complete list, not cut short) and exactly one
 *   pane of the window shows a picker: the call's ID is tied to that picker. The ID only serves to follow the question afterwards (its answer
 *   closes it); whether it can be answered is decided by the screen, so the call's own input is not compared with the picker. Several waiting
 *   calls (an abandoned one, or several asked in one message) say nothing about which one the screen shows, so none is taken up. It is answerable
 *   only when the window has one pane (see `WindowInputService.findPickerScreen`).
 * A tail that does not say (another agent type) changes nothing; an older agent's only says which questions were answered, which closes the
 * held one but opens nothing. `wantsRecovery` is the throttle's verdict.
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
    if (!transcriptClosesQuestion({ ...current, toolUseId: current.toolUseId }, questions) || !(await isInSession())) return current;
    interactionMonitor.closeQuestion(window.id, current.toolUseId);
    current = undefined;
  }
  if (!wantsRecovery) return current;

  const waiting = questions.unanswered;
  if (!waiting || waiting.length !== 1 || questions.truncated || !(await isInSession())) return current;
  const [call] = waiting;
  const lookup = await lookAtScreen(deps, window.id, () => windowInputService.findPickerScreen(window.id), { kind: 'absent' as const });
  if (lookup === 'window_not_found' || lookup.kind === 'absent') return current;
  const content = interactionContentFromToolInput(call.input);
  interactionMonitor.recordRecoveredQuestion(window.id, { toolUseId: call.toolUseId, ...(content ? { content } : {}), screen: lookup.screen, paneIndex: lookup.paneIndex }, now());
  return interactionMonitor.getPendingSnapshot(window.id);
}

/**
 * Looks at the window's screen for the question the monitor holds (identified or not), at most once per throttle interval, and tells the monitor
 * what it found (`InteractionMonitor.applyScreenProbe`): the picker was read (it becomes the one the card shows and has been seen, so a later
 * "no picker" can close the question), no pane shows one (the question closes only if a picker was seen), or every pane is a bare shell (the
 * agent ended: the question closes). A screen that cannot be told, or a look that failed in an expected way (logged), counts as a look that could
 * not read the picker (`unknown`). Returns the question as it stands afterwards.
 */
export async function watchQuestionScreen(
  deps: Pick<QuestionSyncDeps, 'interactionMonitor' | 'windowInputService' | 'now' | 'warn'>,
  throttle: RecoveryThrottle,
  window: Window,
  pending: PendingSnapshot,
): Promise<PendingSnapshot | undefined> {
  const { interactionMonitor, windowInputService, now } = deps;
  if (!throttle.tryAcquire(window.id, now())) return pending;
  const probe = await lookAtScreen(deps, window.id, () => windowInputService.probeQuestionScreen(window.id, pending.paneIndex), { kind: 'unknown' } as const);
  if (probe === 'window_not_found') return pending;
  interactionMonitor.applyScreenProbe(window.id, pending.generation, probe);
  return interactionMonitor.getPendingSnapshot(window.id);
}
