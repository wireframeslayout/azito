import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { readLedger, type LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import { readOutputRecords } from '../../../shared/sessionRunner/outputFile';
import type { OutputRecord, RunnerProcessRecord, RunnerWork } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, runnerDir, runnerEndpoint, sessionDir, type RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { ProcessEntry } from '../../../shared/os/processList';
import { hangingFromDead, livingTree, type ProcessId } from '../../../shared/sessionRunner/processTree';
import { isClaudeCommand, opensConversation, splitCommandLine } from './commandLine';
import { isLocked } from './isLocked';
import type { InspectProcesses, ProcessInfo } from './processInspect';
import { RunnerLink, RunnerUnreachableError, type RunnerLinkHandlers, type Welcome } from './RunnerLink';

/** A runner that has not taken its lock this long after it was launched is not coming. */
const STARTING_MS = 60_000;
/** A process started within this of the recorded time is the recorded one, not a later one with the same id. */
const START_TOLERANCE_MS = 5000;

export interface RunnerDirectoryOptions {
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  platform: NodeJS.Platform;
  uid: number;
  listProcesses(): Promise<ProcessEntry[]>;
  inspect: InspectProcesses;
  /** Every harness conversation ID the conversation has had; `claude` carries one of them on its command line. */
  conversationIds(sessionId: number): string[];
}

/** Why a conversation cannot be said to have nothing running. */
export interface Running {
  reason: string;
  /** The user may say they have checked it (`confirmStopped`): it is something that cannot be looked into. */
  confirmable: boolean;
}

/** What a runner says it is doing. */
export interface RunnerState {
  busy: boolean;
  work: RunnerWork;
}

const IGNORE: RunnerLinkHandlers = { onRecord: () => {}, onPartial: () => {}, onWork: () => {}, onClose: () => {} };

/** A process without a readable command line that may be claude (which is `node` when installed with npm). */
const mayBeClaude = ({ name }: ProcessInfo): boolean => /^(claude|node)(\.exe)?$/i.test(name);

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
   * Why this conversation cannot be said to have nothing running, or null when it has not: a runner holds its lock or is
   * starting, a process a runner recorded (or one living below it) is left, a claude of this user has one of its IDs open,
   * or, while a launch is unaccounted for, a process that may be claude cannot be looked into.
   */
  async whatRuns(sessionId: number): Promise<Running | null> {
    const running = (reason: string): Running => ({ reason, confirmable: false });
    if (this.isHeld(sessionId)) return running('its runner is running');
    if (this.isStarting(sessionId)) return running('a runner is starting');
    const processes = await this.directory.listProcesses();
    const [ours] = this.recorded(sessionId, processes);
    if (ours !== undefined) return running(`a process AZITO started for it is still running (pid ${ours})`);
    this.verify(sessionId, processes);
    return this.othersHaveItOpen(sessionId, processes);
  }

  async isRunning(sessionId: number): Promise<boolean> {
    return (await this.whatRuns(sessionId)) !== null;
  }

  /**
   * Ends what a runner of this conversation recorded and what lives below it, once that runner is gone. Nothing else is
   * ever ended: a claude that only has the same conversation open (a user's terminal, say) blocks a start and is left alone.
   */
  async endOrphans(sessionId: number): Promise<boolean> {
    if (this.isHeld(sessionId)) return false;
    const pids = this.recorded(sessionId, await this.directory.listProcesses());
    for (const pid of pids) this.endTree(pid);
    return pids.length > 0;
  }

  /** The user's word that nothing is left of the launches that cannot be accounted for. Ends nothing. */
  async confirmStopped(sessionId: number): Promise<void> {
    for (const { file, record } of this.records(sessionId)) {
      if (record.pending || record.unverified) this.write(file, { ...record, pending: false, unverified: false });
    }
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
  async stop(sessionId: number, ifIdle = false): Promise<void> {
    for (const { ref, instance } of this.current(sessionId)) {
      try {
        const { link } = await this.connect(ref, instance, Number.MAX_SAFE_INTEGER, IGNORE);
        link.shutdown(ifIdle);
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err; // none is listening
      }
    }
  }

  hasStarted(ref: RunnerDirRef, instance: number): boolean {
    const file = path.join(this.dir(ref), RUNNER_FILES.process(instance));
    return fs.existsSync(file) && !(JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerProcessRecord).pending;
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

  private records(sessionId: number): { file: string; record: RunnerProcessRecord }[] {
    return this.files(sessionId, /^runner-[0-9]+\.json$/)
      .map((file) => ({ file, record: JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerProcessRecord }));
  }

  private write(file: string, record: RunnerProcessRecord): void {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  private identities(record: RunnerProcessRecord): ProcessId[] {
    const { claudePid, claudeStartMs, descendants = [] } = record;
    return [...(claudePid !== null && claudeStartMs !== null ? [{ pid: claudePid, startMs: claudeStartMs }] : []), ...descendants];
  }

  /** What the runners of this conversation recorded that is still the same process, and what lives below it. */
  private recorded(sessionId: number, processes: ProcessEntry[]): number[] {
    const roots = this.records(sessionId).flatMap(({ record }) => this.identities(record));
    return livingTree(processes, roots, START_TOLERANCE_MS).map((p) => p.pid);
  }

  /**
   * The check a runner could not make is made here: the processes were listed and none of what it recorded is left. What
   * hangs from a dead one is only reported.
   */
  private verify(sessionId: number, processes: ProcessEntry[]): void {
    for (const { file, record } of this.records(sessionId)) {
      if (!record.unverified) continue;
      const left = hangingFromDead(processes, this.identities(record), START_TOLERANCE_MS).map((p) => p.pid);
      if (left.length > 0) console.warn(`[sessions] conversation ${sessionId}: processes that may have been left behind: ${left.join(', ')}`);
      this.write(file, { ...record, unverified: false });
    }
  }

  /** A claude of this user with one of the conversation's IDs, or a process that may be one and cannot be looked into. */
  private async othersHaveItOpen(sessionId: number, processes: ProcessEntry[]): Promise<Running | null> {
    const ids = new Set(this.directory.conversationIds(sessionId));
    // A process with no readable command line matters only while some launch of this conversation is unaccounted for:
    // otherwise any elevated program would stop every chat.
    const unaccounted = this.records(sessionId).some(({ record }) => record.pending);
    const candidates = processes.map((p) => ({ pid: p.pid, argv: splitCommandLine(this.directory.platform, p.commandLine) }))
      .filter(({ argv }) => (argv.length === 0 ? unaccounted : isClaudeCommand(argv) && opensConversation(argv, ids)));
    if (candidates.length === 0) return null;
    const infos = await this.directory.inspect(candidates.map((c) => c.pid));
    for (const { pid, argv } of candidates) {
      const info = infos.get(pid);
      if (!info || info.owner === 'other') continue;
      if (argv.length > 0) return { reason: `another claude has this conversation open (pid ${pid}): close it first`, confirmable: false };
      if (mayBeClaude(info)) {
        return { reason: `cannot read the command line of process ${pid} (${info.name}), and an earlier start is unaccounted for: check it, then confirm`, confirmable: true };
      }
    }
    return null;
  }

  private files(sessionId: number, name: RegExp): string[] {
    const root = this.sessionDir(sessionId);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((entry) => name.test(path.basename(entry)))
      .map((entry) => path.join(root, entry));
  }

  /** A runner was launched and has not yet taken the lock (it removes its spec once it has). */
  private isStarting(sessionId: number): boolean {
    return this.files(sessionId, /^spec-[0-9]+\.json$/).some((file) => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat !== undefined && Date.now() - stat.mtimeMs < STARTING_MS;
    });
  }

  private endTree(pid: number): void {
    if (this.directory.platform === 'win32') {
      // One process at a time (what lives below was listed): `/T` follows parent IDs of processes that are gone.
      spawn('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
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
