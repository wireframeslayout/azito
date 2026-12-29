import type { RunRef } from '../../runs/Run';
import type { ExecutionLog, IExecutionLogRepository } from '../ExecutionLog';
import { userInstructionsOf } from '../followUpText';
import type { AgentTurn } from '../turns/AgentTurn';
import type { SqliteAgentTurnRepository } from '../turns/SqliteAgentTurnRepository';

/** What a prompt sent to the agent recorded about how its answer is recognised. */
export interface PromptRecord {
  doneMarker?: string;
  signalFilePath?: unknown;
  outputFilePath?: unknown;
  log: ExecutionLog;
}

/** Something a person asked for that has not led back to a review yet. */
export interface OpenInstruction {
  text: string;
  isRevision: boolean;
}

/** Where the current plan of a phase comes from. */
export interface PlanRound {
  /** Something happened after the phase's own prompt: its output is not the plan any more. */
  followedUp: boolean;
  /** A plan was put before a person since the phase's own prompt. */
  presented: boolean;
  instruction: OpenInstruction | null;
  /** The prompt whose answer may still have to become the plan: the phase's own, or the latest follow-up's. */
  prompt: PromptRecord | null;
  /** The turn of that follow-up, when it was sent over http-signal. */
  followUpTurn: AgentTurn | null;
}

export interface PlanRoundSource {
  logRepo: Pick<IExecutionLogRepository, 'findByRun'>;
  turnRepo: Pick<SqliteAgentTurnRepository, 'findLatestFollowUpByRun'>;
}

type Entry = Record<string, unknown>;
type LoggedRound = Omit<PlanRound, 'followUpTurn'>;

const NO_ROUND: LoggedRound = { followedUp: false, presented: false, instruction: null, prompt: null };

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
    if (entry && isPhasePrompt(log, entry, phase)) prompt = { ...entry, log };
  }
  return prompt;
}

function afterStatus(round: LoggedRound, entry: Entry): LoggedRound {
  if (entry.status === 'plan_changes_requested') {
    return { ...round, followedUp: true, instruction: { text: String(entry.feedback), isRevision: true }, prompt: null };
  }
  if (entry.status === 'follow_up_started') {
    // An answer given while a revision is being made is still part of that revision.
    const instruction = round.instruction?.isRevision ? round.instruction : { text: userInstructionsOf(String(entry.comment)), isRevision: false };
    return { ...round, followedUp: true, instruction, prompt: null };
  }
  if (entry.status === 'phase_review') return { followedUp: true, presented: true, instruction: null, prompt: null };
  return round;
}

/** The one place the round of a plan is read from the records; which records belong together is decided here. */
export function readPlanRound({ logRepo, turnRepo }: PlanRoundSource, run: RunRef, phase: string): PlanRound {
  let round = NO_ROUND;
  for (const log of logRepo.findByRun(run)) {
    const entry = parseEntry(log);
    if (!entry) continue;
    if (log.type === 'status_change') round = afterStatus(round, entry);
    else if (isPhasePrompt(log, entry, phase)) round = { ...NO_ROUND, prompt: { ...entry, log } };
    else if (log.type === 'command' && entry.type === 'follow_up_prompt') round = { ...round, followedUp: true, prompt: { ...entry, log } };
  }
  const turn = round.followedUp && round.prompt ? turnRepo.findLatestFollowUpByRun(run) : null;
  // The nonce ties the turn to the prompt: an earlier follow-up's turn is not this one's answer.
  const followUpTurn = turn && round.prompt?.doneMarker?.endsWith(`_${turn.nonce}`) ? turn : null;
  return { ...round, followUpTurn };
}

/** How far the answer to an interrupted instruction got: it replaced the plan, ended with nothing left to read, left a file, or left nothing. */
export type InterruptedOutcome = 'saved' | 'finished' | 'started' | 'unknown';

const OUTCOMES: Record<InterruptedOutcome, string> = {
  saved: 'The revised plan was already written and is ready for review.',
  finished: 'The agent finished. The plan may already have been replaced by the revised one: check that it reflects the request.',
  started: 'The revised plan may be partly or fully written: check what the agent wrote before sending it again.',
  unknown: 'The request may not have reached the agent: if the plan does not reflect it, send it again.',
};

export function interruptedPlanMessage(instruction: OpenInstruction | null, outcome: InterruptedOutcome): string {
  if (!instruction) {
    return 'The hub restarted while the task was being worked on after a plan review. If you sent a follow-up instruction, check that the plan reflects it, and send it again if not.';
  }
  const when = instruction.isRevision ? 'after plan changes were requested' : 'while a follow-up instruction was being handled';
  const label = instruction.isRevision ? 'Requested changes' : 'Instruction';
  return `The hub restarted ${when}. ${OUTCOMES[outcome]} ${label}: "${instruction.text}"`;
}
