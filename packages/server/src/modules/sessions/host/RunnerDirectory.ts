import { spawn } from 'child_process';
import { SessionError } from '../Session';
import fs from 'fs';
import path from 'path';
import { readLedger, type LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import { readOutputRecords } from '../../../shared/sessionRunner/outputFile';
import { clockShift, readBootClock } from '../../../shared/os/bootClock';
import type { OutputRecord, RunnerProcessRecord, RunnerWork } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, runnerDir, runnerEndpoint, sessionDir, type RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { ProcessEntry } from '../../../shared/os/processList';
import { hangingFromDead, livingTree, type ProcessId } from '../../../shared/sessionRunner/processTree';
import { splitCommandLine } from './commandLine';
import type { HarnessProcesses } from './harness/HostHarness';
import { isLocked } from './isLocked';
import type { InspectProcesses } from './processInspect';
import { RunnerLink, RunnerUnreachableError, type RunnerLinkHandlers, type Welcome } from './RunnerLink';
import { replaceFile } from '../../../shared/fs/replaceFile';

/** A runner that has not taken its lock this long after it was launched is not coming. */
const STARTING_MS = 60_000;
/** A process started within this of the recorded time is the recorded one, not a later one with the same id. */
const START_TOLERANCE_MS = 5000;
const CHECKED_FILE = 'checked.json';

const launchKey = ({ generation, instance }: LaunchId): string => `${generation}/${instance}`;

export interface RunnerDirectoryOptions {
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  platform: NodeJS.Platform;
  uid: number;
  listProcesses(): Promise<ProcessEntry[]>;
  inspect: InspectProcesses;
  /** Every harness conversation ID the conversation has had; its program carries one of them on its command line. */
  conversationIds(sessionId: number): string[];
  /** The programs that may have the conversation open: its harness's, or every known one where that cannot be told. */
  harnessesOf(sessionId: number): readonly HarnessProcesses[];
}

/** One start of a runner. */
export interface LaunchId {
  generation: number;
  instance: number;
}

/** Why a conversation cannot be said to have nothing running. */
export interface Running {
  reason: string;
  /** The user may say they have checked it (`confirmStopped`): it is something that cannot be looked into. */
  confirmable: boolean;
  /** The launches that cannot be accounted for, which a confirmation names. */
  launches?: LaunchId[];
}

/**
 * What the hub has decided about launches, in a file of its own: the records are written by the runners, and writing into
 * them from here could put old content over new.
 */
interface Checked {
  /** The user has checked these: what cannot be told about them is taken as gone. */
  confirmed: string[];
  /** The processes were listed for these, where the runner could not do it at its end. */
  verified: string[];
}

interface Launch {
  id: LaunchId;
  key: string;
  record: RunnerProcessRecord;
}

/** What a runner says it is doing. */
export interface RunnerState {
  busy: boolean;
  work: RunnerWork;
}

const IGNORE: RunnerLinkHandlers = { onRecord: () => {}, onPartial: () => {}, onSettings: () => {}, onWork: () => {}, onClose: () => {} };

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
   * starting, a process a runner recorded (or one living below it) is left or cannot be told from one, a claude of this
   * user has one of its IDs open, or, while a launch is unaccounted for, a process that may be claude cannot be looked into.
   */
  async whatRuns(sessionId: number): Promise<Running | null> {
    const running = (reason: string): Running => ({ reason, confirmable: false });
    if (this.holdsRunner(sessionId)) return running(`its runner is running${await this.namedPids(sessionId)}`);
    if (this.isStarting(sessionId)) return running('a runner is starting');
    const processes = await this.directory.listProcesses();
    const ours = this.recorded(sessionId, processes);
    if (ours.length > 0) return running(`a process AZITO started for it is still running (pid ${ours.join(', ')})`);
    const open = this.unconfirmed(sessionId);
    // What no confirmation covers is answered first.
    const unknown = await this.cannotBeTold(open, processes);
    if (unknown === null) this.verify(sessionId, processes);
    const other = await this.othersHaveItOpen(sessionId, processes, open);
    return other !== null && (!other.confirmable || unknown === null) ? other : unknown;
  }

  async isRunning(sessionId: number): Promise<boolean> {
    // Asked often: a runner that holds its lock is told without reading what it recorded.
    return this.holdsRunner(sessionId) || (await this.whatRuns(sessionId)) !== null;
  }

  async openElsewhere(sessionId: number): Promise<Running | null> {
    const processes = await this.directory.listProcesses();
    const ours = new Set(this.recorded(sessionId, processes));
    return this.othersHaveItOpen(sessionId, processes.filter((p) => !ours.has(p.pid)), []);
  }

  /**
   * Ends what a runner of this conversation recorded and what lives below it, once that runner is gone. Nothing else is
   * ever ended: a claude that only has the same conversation open (a user's terminal, say) blocks a start and is left alone.
   */
  async endOrphans(sessionId: number): Promise<boolean> {
    if (this.holdsRunner(sessionId)) return false;
    const pids = this.recorded(sessionId, await this.directory.listProcesses());
    for (const pid of pids) this.endTree(pid);
    return pids.length > 0;
  }

  /**
   * The user's word that nothing is left of the launches named. Taken only while they are what stops a start: not while a
   * runner is starting or running, nor while a process is known to be there. Ends nothing.
   */
  async confirmStopped(sessionId: number, launches: LaunchId[]): Promise<boolean> {
    const running = await this.whatRuns(sessionId);
    if (!running?.confirmable) return false;
    const open = new Set(running.launches?.map(launchKey));
    const named = launches.map(launchKey);
    if (!named.every((key) => open.has(key))) return false;
    const checked = this.checked(sessionId);
    this.writeChecked(sessionId, { ...checked, confirmed: [...checked.confirmed, ...named] });
    return true;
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

  async hasStarted(ref: RunnerDirRef, instance: number): Promise<boolean> {
    const file = path.join(this.dir(ref), RUNNER_FILES.process(instance));
    return fs.existsSync(file) && !(JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerProcessRecord).pending;
  }

  async readOutput(ref: RunnerDirRef, afterSeq: number): Promise<OutputRecord[]> {
    return readOutputRecords(path.join(this.dir(ref), RUNNER_FILES.output), afterSeq);
  }

  async readLedger(ref: RunnerDirRef): Promise<Map<string, LedgerPhase>> {
    return readLedger(path.join(this.dir(ref), RUNNER_FILES.ledger));
  }

  async errorText(ref: RunnerDirRef): Promise<string> {
    const file = path.join(this.dir(ref), RUNNER_FILES.log);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(-2000).trim() : '';
  }

  /** Whoever asks has seen it gone; a runner that took the conversation since is not to lose its files. */
  protected assertRemovable(sessionId: number): void {
    if (this.holdsRunner(sessionId) || this.isStarting(sessionId)) {
      throw new SessionError(409, 'runner_still_running', 'A runner holds this conversation: its files are kept');
    }
  }

  async remove(sessionId: number): Promise<void> {
    this.assertRemovable(sessionId);
    fs.rmSync(this.sessionDir(sessionId), { recursive: true, force: true });
  }

  /** The conversations that have files here (of this database generation). */
  async storedSessionIds(): Promise<number[]> {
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

  holdsRunner(sessionId: number): boolean {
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

  protected records(sessionId: number): Launch[] {
    return this.files(sessionId, /^runner-[0-9]+\.json$/).map((file) => {
      const id = { generation: Number(path.basename(path.dirname(file))), instance: Number(/([0-9]+)\.json$/.exec(file)![1]) };
      return { id, key: launchKey(id), record: JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerProcessRecord };
    });
  }

  private unconfirmed(sessionId: number): Launch[] {
    const { confirmed } = this.checked(sessionId);
    return this.records(sessionId).filter((launch) => !confirmed.includes(launch.key));
  }

  private checked(sessionId: number): Checked {
    const file = path.join(this.sessionDir(sessionId), CHECKED_FILE);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Checked : { confirmed: [], verified: [] };
  }

  private writeChecked(sessionId: number, checked: Checked): void {
    const file = path.join(this.sessionDir(sessionId), CHECKED_FILE);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(checked), { mode: 0o600 });
    replaceFile(`${file}.tmp`, file);
  }

  /** Who a runner recorded, with their start times as this machine's clock tells them now; no one of before it was restarted. */
  private identities(record: RunnerProcessRecord): ProcessId[] {
    const { claudePid, claudeStartMs, descendants = [], clock } = record;
    const shift = clockShift(clock, readBootClock(this.directory.platform));
    if (shift === null) return [];
    const claude = claudePid !== null && claudeStartMs !== null ? [{ pid: claudePid, startMs: claudeStartMs }] : [];
    return [...claude, ...descendants].map(({ pid, startMs }) => ({ pid, startMs: startMs + shift }));
  }

  /** What the runners of this conversation recorded that is still the same process, and what lives below it. */
  private recorded(sessionId: number, processes: ProcessEntry[]): number[] {
    const roots = this.records(sessionId).flatMap(({ record }) => this.identities(record));
    return livingTree(processes, roots, START_TOLERANCE_MS).map((p) => p.pid);
  }

  /**
   * A recorded ID that is in the list while one of the two start times is unknown: it can be said to be neither that
   * process nor gone. Never ended; it blocks until it is gone or the user has checked.
   */
  private async cannotBeTold(launches: Launch[], processes: ProcessEntry[]): Promise<Running | null> {
    const listed = new Map(processes.map((p) => [p.pid, p]));
    const unknown = launches.flatMap(({ id, record }) => {
      const recorded = [{ pid: record.claudePid, startMs: record.claudeStartMs }, ...(record.descendants ?? [])];
      return recorded.flatMap(({ pid, startMs }) => {
        const found = pid === null ? undefined : listed.get(pid);
        return found && (startMs === null || found.startMs === null) ? [{ id, pid: found.pid }] : [];
      });
    });
    if (unknown.length === 0) return null;
    const infos = await this.directory.inspect(unknown.map((u) => u.pid));
    // Another user's process is not one AZITO started.
    const left = unknown.filter((u) => infos.get(u.pid)?.owner !== 'other' && infos.has(u.pid));
    if (left.length === 0) return null;
    return {
      reason: `cannot tell whether process ${left[0].pid} is the one AZITO started (its start time is not known): check it, then confirm`,
      confirmable: true,
      launches: [...new Map(left.map((u) => [launchKey(u.id), u.id])).values()],
    };
  }

  /**
   * The check a runner could not make is made here: the processes were listed and none of what it recorded is left. What
   * hangs from a dead one is only reported.
   */
  private verify(sessionId: number, processes: ProcessEntry[]): void {
    const checked = this.checked(sessionId);
    const due = this.records(sessionId).filter(({ key, record }) => record.unverified && !checked.verified.includes(key) && !checked.confirmed.includes(key));
    if (due.length === 0) return;
    for (const { record } of due) {
      const left = hangingFromDead(processes, this.identities(record), START_TOLERANCE_MS).map((p) => p.pid);
      if (left.length > 0) console.warn(`[sessions] conversation ${sessionId}: processes that may have been left behind: ${left.join(', ')}`);
    }
    this.writeChecked(sessionId, { ...checked, verified: [...checked.verified, ...due.map((launch) => launch.key)] });
  }

  /** A process of this user with one of the conversation's IDs open, or one that may be it and cannot be looked into. */
  private async othersHaveItOpen(sessionId: number, processes: ProcessEntry[], launches: Launch[]): Promise<Running | null> {
    const ids = new Set(this.directory.conversationIds(sessionId));
    const harnesses = this.directory.harnessesOf(sessionId);
    // A process with no readable command line matters only while some launch of this conversation is unaccounted for:
    // otherwise any elevated program would stop every chat.
    const unaccounted = launches.filter(({ record }) => record.pending).map((launch) => launch.id);
    const candidates = processes.flatMap<{ pid: number; programName: string | null }>((p) => {
      const argv = splitCommandLine(this.directory.platform, p.commandLine);
      if (argv.length === 0) return unaccounted.length > 0 ? [{ pid: p.pid, programName: null }] : [];
      const opener = harnesses.find((harness) => harness.isCommand(argv) && harness.opensConversation(argv, ids));
      return opener ? [{ pid: p.pid, programName: opener.programName }] : [];
    });
    if (candidates.length === 0) return null;
    const infos = await this.directory.inspect(candidates.map((c) => c.pid));
    // What certainly has it open comes first: no confirmation covers it.
    const mine = candidates.filter((c) => { const info = infos.get(c.pid); return info !== undefined && info.owner !== 'other'; });
    const open = mine.find((c) => c.programName !== null);
    if (open) return { reason: `another ${open.programName} has this conversation open (pid ${open.pid}): close it first`, confirmable: false };
    const unreadable = mine.find((c) => harnesses.some((harness) => harness.mayBe(infos.get(c.pid)!)));
    if (!unreadable) return null;
    return {
      reason: `cannot read the command line of process ${unreadable.pid} (${infos.get(unreadable.pid)!.name}), and an earlier start is unaccounted for: check it, then confirm`,
      confirmable: true,
      launches: unaccounted,
    };
  }

  /**
   * The numbers of the latest start's runner and program, to be ended by hand: only those that are still the processes it
   * recorded (the same start time) and this user's, as a number is given to another process later. Says so when none is.
   */
  private async namedPids(sessionId: number): Promise<string> {
    const pids = await this.ownPids(sessionId).catch((err: unknown) => {
      console.warn(`[sessions] conversation ${sessionId}: its processes could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
    return pids.length > 0
      ? ` (pid ${pids.join(', ')})`
      : ' (which of the processes are its own could not be confirmed, so no number is named)';
  }

  private async ownPids(sessionId: number): Promise<number[]> {
    const latest = this.records(sessionId).sort((a, b) => a.id.generation - b.id.generation || a.id.instance - b.id.instance).at(-1);
    if (!latest) return [];
    const { pid, startMs, descendants = [] } = latest.record;
    const runner = pid !== null && startMs !== null ? [{ pid, startMs }] : [];
    const roots = this.identities({ ...latest.record, descendants: [...runner, ...descendants] });
    const pids = livingTree(await this.directory.listProcesses(), roots, START_TOLERANCE_MS).map((p) => p.pid);
    const infos = await this.directory.inspect(pids);
    return pids.filter((each) => infos.get(each)?.owner === 'mine').sort((a, b) => a - b);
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
      if (stat === undefined) return false;
      if (Date.now() - stat.mtimeMs < STARTING_MS) return true;
      // Nothing is starting from it any more, and it holds the environment of claude (tokens).
      fs.rmSync(file, { force: true });
      return false;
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
