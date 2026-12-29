import type { HarnessReader } from '../../shared/sessionRunner/harness/HarnessEvents';
import type { RunnerCommand, RunnerSpec } from '../../shared/sessionRunner/protocol';
import type { OpenedSchedules } from '../scheduleFile';
import type { ScheduleState } from '../../shared/sessionRunner/scheduleTracker';

export interface HarnessExit {
  code: number | null;
  signal: string | null;
  stderrTail: string;
}

export interface HarnessProcess {
  pid: number | null;
  startedAt: number;
}

export interface HarnessHandlers {
  onLine(data: Record<string, unknown>): void;
  /** The harness has ended: said once. */
  onExit(exit: HarnessExit): void;
  /** A process of the harness was started. */
  onProcess(process: HarnessProcess): void;
}

/** One conversation's harness, as the runner drives it. What it does not have is left out. */
export interface HarnessDriver {
  /** The next message can be taken; apart from whether a process runs. */
  readonly takesInput: boolean;
  /** Something is left that has to be ended. */
  readonly alive: boolean;
  /** Resolves once the end has been reported. */
  readonly closed: Promise<void>;
  /** Resolves once the harness has the command; rejects when it cannot be told whether it has. */
  deliver(command: RunnerCommand): Promise<void>;
  /** Only a harness with questions or permission requests. */
  respond?(requestId: string, response: Record<string, unknown>): Promise<void>;
  /** Turns down a request that cannot be answered. */
  decline?(requestId: string): Promise<void>;
  /** Only a harness whose permissions can be changed while it runs; the answer comes as a line. */
  setPermissionMode?(requestId: string, mode: string): Promise<void>;
  /** Only a harness that names conversations; the answer comes as a line. */
  title?(requestId: string, text: string): Promise<void>;
  /** From here on it takes nothing more. */
  refuseInput(): void;
  end(): void;
}

/** What a harness has scheduled, kept for a later runner. */
export interface HarnessSchedules extends OpenedSchedules {
  /** Where it is kept. */
  file: string;
  save(state: ScheduleState): void;
  retry(): void;
}

export interface HarnessDefinition {
  /** As `RunnerSpec.harness` names it. */
  name: string;
  reader: HarnessReader;
  /** Only a harness with schedules. `dir`: the runner's folder. */
  openSchedules?(spec: RunnerSpec, dir: string, onFailure: (reason: string) => void): HarnessSchedules;
  start(spec: RunnerSpec, env: Record<string, string>, handlers: HarnessHandlers): HarnessDriver;
}
