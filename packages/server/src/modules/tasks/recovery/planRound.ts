import type { ExecutionLog } from '../ExecutionLog';

/** What a prompt sent to the agent recorded about how its answer is recognised. */
export interface PromptRecord {
  doneMarker?: string;
  signalFilePath?: unknown;
  outputFilePath?: unknown;
}

/** The plan round a run is in: after a request for changes, only that request's follow-up belongs to it. */
export interface PlanRound {
  requestedChanges: string | null;
  /** The request already led back to a review, so a crash after that lost nothing of it. */
  answered: boolean;
  prompt: PromptRecord | null;
}

type Entry = Record<string, unknown>;

function parseEntry(log: ExecutionLog): Entry | null {
  try {
    const parsed: unknown = JSON.parse(log.content);
    return parsed !== null && typeof parsed === 'object' ? (parsed as Entry) : null;
  } catch {
    return null;
  }
}

function isPhasePrompt(log: ExecutionLog, entry: Entry, phase: string): boolean {
  return log.type === 'command' && entry.type === 'phase_prompt' && entry.phase === phase;
}

export function lastPhasePrompt(logs: readonly ExecutionLog[], phase: string): PromptRecord | null {
  let prompt: PromptRecord | null = null;
  for (const log of logs) {
    const entry = parseEntry(log);
    if (entry && isPhasePrompt(log, entry, phase)) prompt = entry;
  }
  return prompt;
}

export function readPlanRound(logs: readonly ExecutionLog[], phase: string): PlanRound {
  let round: PlanRound = { requestedChanges: null, answered: false, prompt: null };
  for (const log of logs) {
    const entry = parseEntry(log);
    if (!entry) continue;
    if (log.type === 'status_change' && entry.status === 'plan_changes_requested') {
      round = { requestedChanges: String(entry.feedback), answered: false, prompt: null };
    } else if (log.type === 'status_change' && entry.status === 'phase_review') {
      round = { ...round, answered: true };
    } else if (isPhasePrompt(log, entry, phase)) {
      round = { requestedChanges: null, answered: false, prompt: entry };
    } else if (round.requestedChanges !== null && log.type === 'command' && entry.type === 'follow_up_prompt') {
      round = { ...round, prompt: entry };
    }
  }
  return round;
}
