// Whether a Claude Code in a terminal is doing something that ending it would cut off, read from its screen, its processes
// and its record. Each of them can only add a reason: none proves another wrong.
import { blockingWorkerDialog, isWorkerBusy, readInputBox } from '../../tasks/execution/runtime/workerScreen';
import { visibleInputOf, type VisibleInput } from '../../transcripts/chatInputGuard';
import { readQuestionPicker } from '../../transcripts/pickerReader';
import type { BackgroundTasks, SessionTailState } from '../../transcripts/sources/TranscriptSource';
import { SessionError } from '../Session';
import type { InspectedClaude } from './ISessionTerminal';

export interface CliFacts {
  claude: InspectedClaude;
  processStartMs: number;
  tail: SessionTailState;
  /** The hub's own record of a question waiting in the window. */
  hasPendingQuestion: boolean;
  /** What the record says this process started in the background and has not said ended. */
  background: BackgroundTasks;
}

/** A process's start and the record's times are of one machine, read to the second at worst. */
export const START_SLACK_MS = 5000;

/** Claude Code's status line of a running turn: a glyph, what it is doing (a task list names it, in several words) and an ellipsis. */
const SPINNER = /^[·✻✽✶✢✳*]\s+.+…(\s*\(|$)/;
/** The upper line of the input: the rule, with the session's name on it where it has one, or the frame of an older version. */
const INPUT_TOP = /^(─{10,}|╭)/;

/**
 * Whether the status line of a running turn stands over the input. What hangs under it (the task list, a tip) is indented
 * or begins with `⎿`, however long it is.
 */
function showsRunningTurn(screen: string): boolean {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const tops = lines.flatMap((line, i) => (INPUT_TOP.test(line.trim()) ? [i] : []));
  // The last rule is the input's lower one where there are two.
  const top = lines[tops.at(-1) ?? 0]?.trim().startsWith('╭') ? tops.at(-1) : tops.at(-2);
  if (top === undefined) return false;
  const above = lines.slice(0, top).filter((line) => line !== '' && !/^(\s|⎿)/.test(line)).at(-1);
  return above !== undefined && SPINNER.test(above);
}

const busy = (): SessionError => new SessionError(409, 'busy', 'The agent is working in the terminal');
const waiting = (): SessionError => new SessionError(409, 'waiting_input', 'A question or permission request is waiting in the terminal');

const RULE = /^[\s╰]*─{10,}/;
const RUNNING_IN_STATUS = /\d+ (shells?|background (agents?|tasks?))\b/;
const WAITING_FOR_AGENTS = /Waiting for \d+ background agents? to finish/;
/** How far up from the bottom the line of a turn that waits can be: above the input and its status lines. */
const WAITING_LOOKBACK_LINES = 8;

/**
 * What the screen says runs in the background: the status lines below the input, and the line of a turn that waits for
 * an agent. A screen that says nothing proves nothing.
 */
function shownBackground(screen: string): string[] {
  const lines = screen.split('\n').map((line) => line.trim()).filter(Boolean);
  const rule = lines.map((line) => RULE.test(line)).lastIndexOf(true);
  const status = rule < 0 ? [] : lines.slice(rule + 1);
  return [
    ...status.flatMap((line) => RUNNING_IN_STATUS.exec(line)?.[0] ?? []),
    ...lines.slice(-WAITING_LOOKBACK_LINES).flatMap((line) => WAITING_FOR_AGENTS.exec(line)?.[0] ?? []),
  ];
}

/** Throws what stops the move; otherwise returns what is typed and not sent in the input box. */
export function assertCliIdle({ claude, processStartMs, tail, hasPendingQuestion, background }: CliFacts): VisibleInput | null {
  const { screen, shells } = claude;
  if (screen === null) throw new SessionError(409, 'screen_unavailable', 'The screen of the terminal cannot be read');
  if (isWorkerBusy('claude', screen) || showsRunningTurn(screen) || screen.toLowerCase().includes('esc to interrupt')) throw busy();
  if (blockingWorkerDialog('claude', screen) || readQuestionPicker(screen) || hasPendingQuestion || tail.askUserQuestions?.unanswered?.length) throw waiting();
  const box = readInputBox('claude', screen);
  // A dialog takes the place of the input box.
  if (box.state === 'unknown' || box.state === 'disabled') throw new SessionError(409, 'input_unreadable', 'The input of the terminal cannot be read: a dialog may be open');
  if (box.state === 'ambiguous' && box.text.startsWith('Press up to')) throw busy();
  // A turn an earlier process left unfinished is not being worked on by this one.
  const current = tail.lastEntryTimestampMs === null || tail.lastEntryTimestampMs >= processStartMs - START_SLACK_MS;
  // Asked of the record too, whatever the screen shows: a reply that did not end the turn is followed by more.
  if ((tail.state === 'in_progress' && current) || background.midTurn) throw busy();
  const running = [...background.running, ...shells, ...shownBackground(screen)];
  if (running.length > 0) throw new SessionError(409, 'background_running', 'Background work is still running in the terminal', { tasks: running });
  if (background.unidentified) throw new SessionError(409, 'background_unknown', 'Whether what was started in the background has ended cannot be told');
  return box.state === 'filled' ? visibleInputOf(box.text) : null;
}
