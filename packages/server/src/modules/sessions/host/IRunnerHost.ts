import type { LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import type { OutputRecord } from '../../../shared/sessionRunner/protocol';
import type { RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { Running } from './RunnerDirectory';
import type { RunnerLink, RunnerLinkHandlers, Welcome } from './RunnerLink';
import type { LaunchId } from './RunnerDirectory';

export interface LaunchRequest {
  ref: RunnerDirRef;
  instance: number;
  cwd: string;
  /** The arguments of `claude`; the program itself and the environment are the host's. */
  args: string[];
  configDir: string | null;
  launchSignature: string;
  /** The hub's tools: the content of `--mcp-config` (the host writes the file), and what it adds to the environment. */
  mcp: { config: string; env: Record<string, string> };
}

/**
 * Everything the hub does on the machine a conversation runs on: its runner's files, processes and endpoint. The hub's own
 * machine is `LocalRunnerHost`; an agent server is another implementation.
 */
export interface IRunnerHost {
  /** Writes the runner's files and starts it, apart from the hub so that it outlives a restart. */
  launch(request: LaunchRequest): Promise<void>;
  /** Connects to the runner of `instance`; rejects with `RunnerUnreachableError` when nothing listens. */
  connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }>;
  /**
   * True until it is certain that no runner holds this conversation and no `claude` of it is a process. A connection that
   * ended says nothing about this.
   */
  isRunning(sessionId: number): Promise<boolean>;
  /** True while a runner holds the conversation (cheaper than `isRunning`: no processes are listed). */
  holdsRunner(sessionId: number): boolean;
  /** Why `isRunning` is true; null when it is not. */
  whatRuns(sessionId: number): Promise<Running | null>;
  /** The user has checked what could not be looked into: the launches that cannot be accounted for are closed. */
  confirmStopped(sessionId: number, launches: LaunchId[]): Promise<boolean>;
  /** Ends what a runner that is gone recorded having started. False: a runner is there, or there was none to end. */
  endOrphans(sessionId: number): Promise<boolean>;
  /** Whether that runner wrote down who it is (it does so as soon as `claude` is started). */
  hasStarted(ref: RunnerDirRef, instance: number): boolean;
  /** What the runners of this conversation wrote after `afterSeq`, read from the file. */
  readOutput(ref: RunnerDirRef, afterSeq: number): OutputRecord[];
  readLedger(ref: RunnerDirRef): Map<string, LedgerPhase>;
  /** What a runner that could not start left behind. */
  errorText(ref: RunnerDirRef): string;
  /** Asks whatever runner holds a conversation to end, for one whose record is gone (no generation or instance known). */
  stop(sessionId: number): Promise<void>;
  remove(sessionId: number): void;
  /** The conversations that have files here (of this database generation). */
  storedSessionIds(): number[];
}
