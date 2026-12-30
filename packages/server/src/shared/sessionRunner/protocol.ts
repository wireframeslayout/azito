// The wire and file formats between the hub and a session runner (one process per conversation that owns the program of its
// harness, the one that runs the AI). Names that say `claude` here are that program whatever the harness: hubs and runners of
// different builds read each other by them. The runner and the hub are separate processes that may be of different builds for a while (a hub update leaves runners
// running), so a change here keeps old runners readable or bumps RUNNER_PROTOCOL.
import type { BootClock } from '../os/bootClock';

export const RUNNER_PROTOCOL = 1;

/** What a runner says it can be asked to do besides commands (`welcome.features`). */
export const RUNNER_FEATURE_TITLE = 'title';
export const RUNNER_FEATURE_PERMISSION_MODE = 'permission_mode';
/** It reads `RunnerSpec.schedulesUnknown`: what it says of its schedules from then on includes that doubt. */
export const RUNNER_FEATURE_SCHEDULES_UNKNOWN = 'schedules_unknown';

/** Set in the environment of every `claude` a runner starts: the harness hooks send nothing when it is there. */
export const HEADLESS_SESSION_ENV = 'AZITO_HEADLESS_SESSION';

/** Everything a runner needs, written by the hub to an owner-only file (a Windows task cannot carry an environment). */
export interface RunnerSpec {
  protocol: number;
  sessionId: number;
  /** The hub's database generation: only a hub of the same one is listened to. */
  dbGeneration: number;
  /** Raised each time the owner of the conversation changes. */
  sessionGeneration: number;
  /** Raised at every start of a runner for this conversation. */
  instance: number;
  endpoint: string;
  cwd: string;
  /** Which harness; not written by a hub from before it, and then it is `claude` (Claude Code). */
  harness?: string;
  /** The program (and leading arguments) that is the harness, then the arguments of this start. */
  command: string[];
  args: string[];
  env: Record<string, string>;
  /** What the settings of this start were; the hub compares it with the conversation's current ones. */
  launchSignature: string;
  /** There may be schedules that no file of a runner says (a CLI made them): the list starts as not known. */
  schedulesUnknown: boolean;
  idleMs: number;
  hublessMs: number;
  /** With no hub, how long background work and schedules are kept going. */
  hublessWorkMs: number;
  maxOutputBytes: number;
  /** Records are numbered after this one at least. */
  outputFrom: number;
  /** The one-shot Windows task that started the runner: it deletes it when it ends. Null elsewhere. */
  windowsTask: { name: string; schtasks: string } | null;
}

/** Who the runner and its harness process (`claudePid`, `claudeStartMs`: whatever the harness) are, for the hub to see whether they are still there. */
export interface RunnerProcessRecord {
  pid: number | null;
  startMs: number | null;
  claudePid: number | null;
  claudeStartMs: number | null;
  /** The clock the start times were read by (Linux). */
  clock?: BootClock | null;
  /**
   * Others that may still run: the harness processes `claudePid` took over from, and (Windows only) what was seen to descend
   * from the harness and may outlive it.
   */
  descendants?: { pid: number; startMs: number }[];
  /** Written by the hub at the launch and not yet replaced by the runner: what this start did is not known. */
  pending?: boolean;
  /** The runner could not make its last look at what claude left running. */
  unverified?: boolean;
}

export type RunnerCommand =
  | { id: string; kind: 'user'; text: string }
  /** `target`: the message, or the turn the agent started by itself (its `self-…` ID). It never stops anything else. */
  | { id: string; kind: 'interrupt'; target: string }
  | { id: string; kind: 'stop_task'; taskId: string };

/** What `claude` does besides the messages it was given: the hub shows it and does not end it unasked. */
export interface RunnerWork {
  /** The ID of the turn it started by itself (a background task finished) and is in; null when it is in none. */
  selfTurn: string | null;
  background: { id: string; description: string }[];
  /** What it will do later: it does not end unasked, but it may be started again (a resume brings most of them back). */
  schedules: RunnerSchedule[];
  /** The list of schedules could not be read: there may be some. */
  schedulesUnknown: boolean;
}

export interface RunnerSchedule {
  id: string;
  /** What it does, cut to 200 characters. */
  description: string;
  /** '' for a wakeup, which has only a time. */
  humanSchedule: string;
  recurring: boolean;
  /** Epoch ms; null when `claude` did not say. */
  nextFireAt: number | null;
  /** Epoch ms after which it no longer counts. */
  expiresAt: number;
  /** False: a `claude` started again does not have it. */
  survivesRestart: boolean;
}

export const NO_WORK: RunnerWork = { selfTurn: null, background: [], schedules: [], schedulesUnknown: false };

export function hasSchedules(work: Pick<RunnerWork, 'schedules' | 'schedulesUnknown'>): boolean {
  return work.schedules.length > 0 || work.schedulesUnknown;
}

/** What each does, to name them to a person. */
export function scheduleNames(schedules: readonly RunnerSchedule[]): string[] {
  return schedules.map((schedule) => schedule.description || schedule.id);
}

/**
 * `delivered`: written to `claude` (now or earlier). `unknown`: the runner wrote the ID down and cannot say whether `claude`
 * got it: never sent again. `rejected`: not written down, so it can be sent to another runner.
 */
export type ReceiptOutcome = 'delivered' | 'unknown' | 'rejected';

/**
 * One numbered line of the output file. `claude`: a line of the harness's output, whatever the harness. `runner`: what the
 * runner itself saw (`claude_exit`: the harness ended, whatever the harness).
 */
export interface OutputRecord {
  seq: number;
  source: 'claude' | 'runner';
  data: Record<string, unknown>;
}

export type HubMessage =
  | { type: 'hello'; nonce: string }
  | { type: 'auth'; mac: string; dbGeneration: number; sessionGeneration: number; afterSeq: number }
  | { type: 'command'; command: RunnerCommand }
  | { type: 'respond'; requestId: string; response: Record<string, unknown> }
  | { type: 'ack'; seq: number }
  /** Best effort: asks for a title of the conversation from the start of `text`. Never kept or sent again. */
  | { type: 'title'; requestId: string; text: string }
  /**
   * Has the running `claude` follow another permission mode (`welcome.features`), also in a turn. `launchSignature` is
   * what the runner is once it has. Answered with a `receipt`.
   */
  | { type: 'permission_mode'; id: string; mode: string; launchSignature: string }
  /** `ifIdle`: ignored while a turn, a request or a background task is open. `keepSchedules`: also while anything is scheduled. */
  | { type: 'shutdown'; ifIdle?: boolean; keepSchedules?: boolean };

export type RunnerMessage =
  | { type: 'challenge'; nonce: string; mac: string }
  | { type: 'refused'; reason: string }
  /** `harness`: which one the runner runs (`RunnerSpec.harness`); not said by a runner from before it. */
  | { type: 'welcome'; busy: boolean; lastSeq: number; launchSignature: string; openRequests: Record<string, unknown>[]; work: RunnerWork; features?: string[]; harness?: string }
  | { type: 'work'; work: RunnerWork }
  /** What the running `claude` is set to changed without a new start. */
  | { type: 'settings'; launchSignature: string }
  | { type: 'record'; record: OutputRecord }
  | { type: 'partial'; data: Record<string, unknown> }
  | { type: 'receipt'; id: string; outcome: ReceiptOutcome; reason?: string };
