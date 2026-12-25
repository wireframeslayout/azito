import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { readLedger, type LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import { readOutputRecords } from '../../../shared/sessionRunner/outputFile';
import type { OutputRecord, RunnerProcessRecord, RunnerWork } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, runnerDir, runnerEndpoint, sessionDir, type RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { ProcessEntry } from '../../../shared/os/processList';
import { isLocked } from './isLocked';
import { RunnerLink, RunnerUnreachableError, type RunnerLinkHandlers, type Welcome } from './RunnerLink';

/** A process started within this of the recorded time is the recorded one, not a later one with the same id. */
const START_TOLERANCE_MS = 5000;

export interface RunnerDirectoryOptions {
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  platform: NodeJS.Platform;
  uid: number;
  listProcesses(): Promise<ProcessEntry[]>;
  /** Every harness conversation ID the conversation has had; `claude` carries one of them on its command line. */
  conversationIds(sessionId: number): string[];
}

/** What a runner says it is doing. */
export interface RunnerState {
  busy: boolean;
  work: RunnerWork;
}

const IGNORE: RunnerLinkHandlers = { onRecord: () => {}, onPartial: () => {}, onWork: () => {}, onClose: () => {} };

/** `claude` started by a runner, told apart from one a user opened on the same conversation in a terminal. */
const isHeadless = (commandLine: string): boolean => /--permission-prompt-tool"? +"?stdio/.test(commandLine);

/**
 * The runners of this machine as their files and processes show them: for the hub, and for commands run while the hub is
 * stopped (`azito rollback`). Nothing here starts one.
 */
export class RunnerDirectory {
  constructor(protected readonly directory: RunnerDirectoryOptions) {}

  async connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    const dir = this.dir(ref);
    const key = this.readKey(dir);
    if (key === null) throw new RunnerUnreachableError('No runner was started for this conversation');
    const auth = { key, dbGeneration: this.directory.dbGeneration, sessionGeneration: ref.sessionGeneration, afterSeq };
    return RunnerLink.connect(this.endpoint(dir, key, instance), auth, handlers);
  }

  /**
   * True until it is certain nothing of this conversation runs: no runner holds its lock, no process a runner recorded is
   * left, and no process carries one of its conversation IDs (a `claude` whose runner died before it could record it, or
   * one a user opened elsewhere).
   */
  async isRunning(sessionId: number): Promise<boolean> {
    if (this.isHeld(sessionId)) return true;
    const processes = await this.directory.listProcesses();
    return this.recorded(sessionId, processes).length > 0 || this.named(sessionId, processes).length > 0;
  }

  /** Ends the headless `claude`s whose runner is gone. False: a runner is there, or there was none to end. */
  async endOrphans(sessionId: number): Promise<boolean> {
    if (this.isHeld(sessionId)) return false;
    const processes = await this.directory.listProcesses();
    const ours = this.named(sessionId, processes).filter((p) => isHeadless(p.commandLine)).map((p) => p.pid);
    const pids = [...new Set([...this.recorded(sessionId, processes), ...ours])];
    for (const pid of pids) this.endTree(pid);
    return pids.length > 0;
  }

  /** What the listening runner says it is doing; null when none answers. */
  async probe(sessionId: number): Promise<RunnerState | null> {
    for (const { ref, instance } of this.current(sessionId)) {
      try {
        const { link, welcome } = await this.connect(ref, instance, Number.MAX_SAFE_INTEGER, IGNORE);
        link.close();
        return { busy: welcome.busy, work: welcome.work };
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err;
      }
    }
    return null;
  }

  /** Asks whatever runner holds a conversation to end (the generation and instance are read from its files). */
  async stop(sessionId: number): Promise<void> {
    for (const { ref, instance } of this.current(sessionId)) {
      try {
        const { link } = await this.connect(ref, instance, Number.MAX_SAFE_INTEGER, IGNORE);
        link.shutdown();
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err; // none is listening
      }
    }
  }

  hasStarted(ref: RunnerDirRef, instance: number): boolean {
    return fs.existsSync(path.join(this.dir(ref), RUNNER_FILES.process(instance)));
  }

  readOutput(ref: RunnerDirRef, afterSeq: number): OutputRecord[] {
    return readOutputRecords(path.join(this.dir(ref), RUNNER_FILES.output), afterSeq);
  }

  readLedger(ref: RunnerDirRef): Map<string, LedgerPhase> {
    return readLedger(path.join(this.dir(ref), RUNNER_FILES.ledger));
  }

  errorText(ref: RunnerDirRef): string {
    const file = path.join(this.dir(ref), RUNNER_FILES.log);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(-2000).trim() : '';
  }

  remove(sessionId: number): void {
    fs.rmSync(this.sessionDir(sessionId), { recursive: true, force: true });
  }

  /** The conversations that have files here (of this database generation). */
  storedSessionIds(): number[] {
    if (!fs.existsSync(this.directory.root)) return [];
    const name = new RegExp(`^g${this.directory.dbGeneration}-([0-9]+)$`);
    return fs.readdirSync(this.directory.root).flatMap((entry) => {
      const id = name.exec(entry)?.[1];
      return id ? [Number(id)] : [];
    });
  }

  protected dir(ref: RunnerDirRef): string {
    return runnerDir(this.directory.root, this.directory.dbGeneration, ref);
  }

  protected endpoint(dir: string, key: string, instance: number): string {
    return runnerEndpoint(this.directory.platform, dir, key, instance, this.directory.uid);
  }

  protected readKey(dir: string): string | null {
    const file = path.join(dir, RUNNER_FILES.key);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
  }

  private sessionDir(sessionId: number): string {
    return sessionDir(this.directory.root, this.directory.dbGeneration, sessionId);
  }

  private isHeld(sessionId: number): boolean {
    return isLocked(path.join(this.sessionDir(sessionId), RUNNER_FILES.lock));
  }

  private current(sessionId: number): { ref: RunnerDirRef; instance: number }[] {
    const root = this.sessionDir(sessionId);
    const generations = fs.existsSync(root) ? fs.readdirSync(root).filter((entry) => /^[0-9]+$/.test(entry)).map(Number) : [];
    return generations.map((sessionGeneration) => {
      const ref = { sessionId, sessionGeneration };
      return { ref, instance: Number(fs.readFileSync(path.join(this.dir(ref), RUNNER_FILES.instance), 'utf8')) };
    });
  }

  /** The processes any runner of this conversation recorded (claude and what descends from it) that are still the same. */
  private recorded(sessionId: number, processes: ProcessEntry[]): number[] {
    const root = this.sessionDir(sessionId);
    if (!fs.existsSync(root)) return [];
    const records = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((entry) => /runner-[0-9]+\.json$/.test(entry))
      .map((entry) => JSON.parse(fs.readFileSync(path.join(root, entry), 'utf8')) as RunnerProcessRecord);
    const wanted = records.flatMap((r) => [
      ...(r.claudePid !== null && r.claudeStartMs !== null ? [{ pid: r.claudePid, startMs: r.claudeStartMs }] : []),
      ...(r.descendants ?? []),
    ]);
    return wanted.filter(({ pid, startMs }) => processes.some((p) => (
      p.pid === pid && p.startMs !== null && Math.abs(p.startMs - startMs) <= START_TOLERANCE_MS
    ))).map(({ pid }) => pid);
  }

  /** The processes started to continue (or create) one of this conversation's IDs. */
  private named(sessionId: number, processes: ProcessEntry[]): ProcessEntry[] {
    const ids = this.directory.conversationIds(sessionId);
    if (ids.length === 0) return [];
    const flag = new RegExp(`--(session-id|resume)"? +"?(${ids.join('|')})(?![0-9a-f-])`);
    return processes.filter((p) => flag.test(p.commandLine));
  }

  private endTree(pid: number): void {
    if (this.directory.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
      return;
    }
    // A runner starts claude as the leader of its group; a process that is not one is ended by itself.
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL');
        return;
      } catch {
        // No such group (or it ended in between).
      }
    }
  }
}
