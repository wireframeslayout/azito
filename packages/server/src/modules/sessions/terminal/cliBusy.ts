// Whether a Claude Code in a terminal is doing something that ending it would cut off, read from its screen, its processes
// and its record. Each of them can only add a reason: none proves another wrong.
import { blockingWorkerDialog, readInputBox } from '../../tasks/execution/runtime/workerScreen';
import { visibleInputOf, type VisibleInput } from '../../transcripts/chatInputGuard';
import { readQuestionPicker } from '../../transcripts/pickerReader';
import type { ConversationSource, SessionTailState, TranscriptEntry } from '../../transcripts/sources/TranscriptSource';
import { SessionError } from '../Session';
import type { InspectedClaude } from './ISessionTerminal';

export interface CliFacts {
  claude: InspectedClaude;
  tail: SessionTailState;
  /** The hub's own record of a question waiting in the window. */
  hasPendingQuestion: boolean;
  /** Background work the record says was started by this process and has not said it ended. */
  background: string[];
}

const busy = (): SessionError => new SessionError(409, 'busy', 'The agent is working in the terminal');
const waiting = (): SessionError => new SessionError(409, 'waiting_input', 'A question or permission request is waiting in the terminal');

/** Throws what stops the move; otherwise returns what is typed and not sent in the input box. */
export function assertCliIdle({ claude, tail, hasPendingQuestion, background }: CliFacts): VisibleInput | null {
  const { screen, shells } = claude;
  if (screen === null) throw new SessionError(409, 'screen_unavailable', 'The screen of the terminal cannot be read');
  if (screen.toLowerCase().includes('esc to interrupt')) throw busy();
  if (blockingWorkerDialog('claude', screen) || readQuestionPicker(screen) || hasPendingQuestion || tail.askUserQuestions?.unanswered?.length) throw waiting();
  const box = readInputBox('claude', screen);
  // A dialog takes the place of the input box.
  if (box.state === 'unknown' || box.state === 'disabled') throw new SessionError(409, 'input_unreadable', 'The input of the terminal cannot be read: a dialog may be open');
  if (box.state === 'ambiguous' && box.text.startsWith('Press up to')) throw busy();
  if (tail.state === 'in_progress') throw busy();
  const running = [...background, ...shells];
  if (running.length > 0) throw new SessionError(409, 'background_running', 'Background work is still running in the terminal', { tasks: running });
  return box.state === 'filled' ? visibleInputOf(box.text) : null;
}

const BACKGROUND_INPUT = /"run_in_background"\s*:\s*true/;
/** What Claude Code answers the call that started something in the background with. */
const BACKGROUND_RESULT = /^(Command running in background|Async agent launched)/;
const STOPPING_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash']);
/** The process's start and the record's times are of one machine, read to the second at worst. */
const START_SLACK_MS = 5000;

function describe(input: string): string {
  try {
    const parsed = JSON.parse(input) as { description?: unknown; command?: unknown };
    const text = parsed.description ?? parsed.command;
    if (typeof text === 'string') return text.slice(0, 200);
  } catch {
    // Cut off: shown as it is.
  }
  return input.slice(0, 200);
}

/** The record from the newest back to what was written before `since`. */
async function entriesSince(source: ConversationSource, conversationId: string, since: number): Promise<TranscriptEntry[]> {
  const unreadable = () => new SessionError(409, 'record_unreadable', 'The record of the conversation cannot be read');
  const latest = await source.readSession(conversationId);
  if (!latest) throw unreadable();
  const isAfter = (entry: TranscriptEntry): boolean => entry.timestamp === null || Date.parse(entry.timestamp) >= since;
  let entries = latest.entries;
  let { startOffset: offset, hasOlder } = latest;
  while (hasOlder && entries.every(isAfter)) {
    const older = await source.readSessionBefore(conversationId, offset);
    if (!older || older.prevOffset >= offset) throw unreadable();
    entries = [...older.entries, ...entries];
    offset = older.prevOffset;
    hasOlder = older.hasOlder;
  }
  return entries.filter(isAfter);
}

/**
 * What this process started in the background and the record does not say has ended. A notification does not name its
 * call here, so they are counted: each ends one.
 */
export async function unfinishedBackground(source: ConversationSource, conversationId: string, processStartMs: number): Promise<string[]> {
  const entries = await entriesSince(source, conversationId, processStartMs - START_SLACK_MS);
  const blocks = entries.flatMap((entry) => entry.blocks);
  const calls = blocks.flatMap((block) => (block.kind === 'tool_use' && BACKGROUND_INPUT.test(block.input) ? [describe(block.input)] : []));
  const answered = blocks.filter((block) => block.kind === 'tool_result' && BACKGROUND_RESULT.test(block.text)).length;
  const ended = entries.filter((entry) => entry.systemKind === 'task_notification').length
    + blocks.filter((block) => block.kind === 'tool_use' && STOPPING_TOOLS.has(block.name)).length;
  // A long input is cut before its flag: then only the answer says it.
  const started = Math.max(calls.length, answered);
  if (started <= ended) return [];
  return Array.from({ length: started - ended }, (_, i) => calls[ended + i] ?? 'a background task');
}
