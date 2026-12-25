import type { LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import type { OutputRecord } from '../../../shared/sessionRunner/protocol';
import type { RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { IRunnerHost, LaunchRequest } from './IRunnerHost';
import type { LaunchId, Running, RunnerState } from './RunnerDirectory';
import type { RunnerLink, RunnerLinkHandlers, Welcome } from './RunnerLink';

export interface RunnerHostsDeps {
  local: IRunnerHost;
  /** The host of the server a conversation is on; the hub's own for one it has no record of. Throws when that server is gone. */
  of(sessionId: number): IRunnerHost;
  /** The conversations on agent servers that may have files there, from the hub's records (their machines are not asked). */
  remoteSessionIds(): Promise<number[]>;
}

/** Every machine's runners as one host: each conversation is answered by the machine it is on. */
export class RunnerHosts implements IRunnerHost {
  constructor(private readonly deps: RunnerHostsDeps) {}

  async launch(request: LaunchRequest): Promise<void> {
    return this.deps.of(request.ref.sessionId).launch(request);
  }

  async connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    return this.deps.of(ref.sessionId).connect(ref, instance, afterSeq, handlers);
  }

  async isRunning(sessionId: number): Promise<boolean> {
    return this.deps.of(sessionId).isRunning(sessionId);
  }

  async whatRuns(sessionId: number): Promise<Running | null> {
    return this.deps.of(sessionId).whatRuns(sessionId);
  }

  async confirmStopped(sessionId: number, launches: LaunchId[]): Promise<boolean> {
    return this.deps.of(sessionId).confirmStopped(sessionId, launches);
  }

  async endOrphans(sessionId: number): Promise<boolean> {
    return this.deps.of(sessionId).endOrphans(sessionId);
  }

  async hasStarted(ref: RunnerDirRef, instance: number): Promise<boolean> {
    return this.deps.of(ref.sessionId).hasStarted(ref, instance);
  }

  async readOutput(ref: RunnerDirRef, afterSeq: number): Promise<OutputRecord[]> {
    return this.deps.of(ref.sessionId).readOutput(ref, afterSeq);
  }

  async readLedger(ref: RunnerDirRef): Promise<Map<string, LedgerPhase>> {
    return this.deps.of(ref.sessionId).readLedger(ref);
  }

  async errorText(ref: RunnerDirRef): Promise<string> {
    return this.deps.of(ref.sessionId).errorText(ref);
  }

  async probe(sessionId: number): Promise<RunnerState | null> {
    return this.deps.of(sessionId).probe(sessionId);
  }

  async openElsewhere(sessionId: number): Promise<Running | null> {
    return this.deps.of(sessionId).openElsewhere(sessionId);
  }

  async stop(sessionId: number, ifIdle?: boolean): Promise<void> {
    return this.deps.of(sessionId).stop(sessionId, ifIdle);
  }

  async remove(sessionId: number): Promise<void> {
    return this.deps.of(sessionId).remove(sessionId);
  }

  async storedSessionIds(): Promise<number[]> {
    return [...new Set([...await this.deps.local.storedSessionIds(), ...await this.deps.remoteSessionIds()])];
  }
}
