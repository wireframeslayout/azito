import type { LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import type { OutputRecord } from '../../../shared/sessionRunner/protocol';
import type { RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { Running } from './RunnerDirectory';
import type { RunnerLink, RunnerLinkHandlers, Welcome } from './RunnerLink';
import type { LaunchId, RunnerState } from './RunnerDirectory';

export interface LaunchRequest {
  ref: RunnerDirRef;
  instance: number;
  cwd: string;
  /** The arguments of `claude`; the program itself and the environment are the host's. */
  args: string[];
  configDir: string | null;
  /** What the hub adds to the environment of `claude`: what a window the user opens is given, and nothing else of the hub's. */
  env: Record<string, string>;
  launchSignature: string;
  /**
   * The number of the last record the hub has taken in. What the runner writes is numbered after it, also where there is no
   * earlier output file (a hub whose ID changed, an agent whose folder was lost): lower numbers would be passed over.
   */
  outputFrom: number;
  /** A CLI may have scheduled something in this conversation: see `RunnerSpec.schedulesUnknown`. */
  schedulesUnknown: boolean;
  /**
   * The hub's tools: the content of `--mcp-config` (the host writes the file), what it adds to the environment, and the
   * hub's host, reached without a proxy. Null where the conversation is started without them.
   */
  mcp: { config: string; env: Record<string, string>; directHost: string } | null;
  /** Told when the host starts `claude` without the hub's tools although `mcp` was given, and why. */
  toolsUnavailable(reason: string): void;
}

/**
 * Everything the hub does on the machine a conversation runs on: its runner's files, processes and endpoint. The hub's own
 * machine is `LocalRunnerHost`; an agent server is another implementation.
 *
 * What cannot be checked rejects (a host that cannot be reached, a process list or a file that cannot be read). It is
 * never answered as "nothing is there" (`false`, `null`, an empty list): a second runner would be started on that answer.
 * A caller keeps what it has (the slot, the files, the open turn) when a check rejects.
 */
export interface IRunnerHost {
  /** Writes the runner's files and starts it, apart from the hub so that it outlives a restart. */
  launch(request: LaunchRequest): Promise<void>;
  /** Connects to the runner of `instance`; rejects with `RunnerUnreachableError` when nothing listens. */
  connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }>;
  /**
   * True until it is certain that no runner holds this conversation and no `claude` of it is a process. A connection that
   * ended says nothing about this. Rejects when it cannot be checked, like `whatRuns` and `endOrphans`.
   */
  isRunning(sessionId: number): Promise<boolean>;
  /** Why `isRunning` is true; null when it is not. */
  whatRuns(sessionId: number): Promise<Running | null>;
  /**
   * A `claude` that has this conversation open and is not the runner's: one started in a terminal. Asked while a runner is
   * connected, when `whatRuns` can only say that the runner is there. Rejects when it cannot be checked.
   */
  openElsewhere(sessionId: number): Promise<Running | null>;
  /** The user has checked what could not be looked into: the launches that cannot be accounted for are closed. */
  confirmStopped(sessionId: number, launches: LaunchId[]): Promise<boolean>;
  /** Ends what a runner that is gone recorded having started. False: a runner is there, or there was none to end. */
  endOrphans(sessionId: number): Promise<boolean>;
  /** Whether that runner wrote down who it is (it does so as soon as `claude` is started). */
  hasStarted(ref: RunnerDirRef, instance: number): Promise<boolean>;
  /** What the runners of this conversation wrote after `afterSeq`, read from the file. */
  readOutput(ref: RunnerDirRef, afterSeq: number): Promise<OutputRecord[]>;
  readLedger(ref: RunnerDirRef): Promise<Map<string, LedgerPhase>>;
  /** What a runner that could not start left behind. */
  errorText(ref: RunnerDirRef): Promise<string>;
  /** What the listening runner says it is doing; null when none answers. */
  probe(sessionId: number): Promise<RunnerState | null>;
  /**
   * Asks whatever runner holds a conversation to end, for one whose record is gone (no generation or instance known).
   * `ifIdle`: it ignores this while it is working.
   */
  stop(sessionId: number, ifIdle?: boolean): Promise<void>;
  remove(sessionId: number): Promise<void>;
  /** The conversations that have files here (of this database generation). */
  storedSessionIds(): Promise<number[]>;
}
