import { randomBytes } from 'crypto';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { readLedger, type LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import { readOutputRecords } from '../../../shared/sessionRunner/outputFile';
import { RUNNER_PROTOCOL, type OutputRecord, type RunnerProcessRecord, type RunnerSpec } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, ensurePrivateSocketDir, runnerDir, runnerEndpoint, sessionDir, unixSocketDir, type RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { ProcessEntry } from '../../../shared/os/processList';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { IRunnerHost, LaunchRequest } from './IRunnerHost';
import { buildClaudeEnv } from './runnerEnv';
import { needsSystemdScope, scopeCommand, spawnDetached, type CgroupProbe } from './posixLaunch';
import { isLocked } from './isLocked';
import { runnerTaskName, startByTask, type WindowsTaskEnv } from './windowsLaunch';
import { RunnerLink, RunnerUnreachableError, type RunnerLinkHandlers, type Welcome } from './RunnerLink';

/** A process started within this of the recorded time is the recorded one, not a later one with the same id. */
const START_TOLERANCE_MS = 5000;

export interface RunnerTiming {
  idleMs: number;
  hublessMs: number;
  maxOutputBytes: number;
}

export const DEFAULT_RUNNER_TIMING: RunnerTiming = { idleMs: 5 * 60_000, hublessMs: 10 * 60_000, maxOutputBytes: 20 * 1024 * 1024 };

export interface LocalRunnerHostOptions {
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  platform: NodeJS.Platform;
  uid: number;
  env: Record<string, string | undefined>;
  guard: SecretFileGuard;
  runnerCommand: string[];
  claudeCommand: string[];
  listProcesses(): Promise<ProcessEntry[]>;
  timing: RunnerTiming;
  /** Linux only: how to tell whether a restart of the hub would take the runner with it. */
  cgroup?: CgroupProbe;
  /** Windows only. */
  windows?: WindowsTaskEnv;
}

export class LocalRunnerHost implements IRunnerHost {
  constructor(private readonly options: LocalRunnerHostOptions) {}

  async launch(request: LaunchRequest): Promise<void> {
    const dir = this.dir(request.ref);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = this.ensureKey(dir);
    const name = this.options.platform === 'win32' ? runnerTaskName(dir, request.instance) : null;
    const specFile = path.join(dir, RUNNER_FILES.spec(request.instance));
    this.options.guard.writeSecretFile(specFile, JSON.stringify(this.spec(request, dir, key, name)));
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.instance), String(request.instance));
    try {
      await this.start([...this.options.runnerCommand, specFile], request.cwd, name);
    } catch (err) {
      fs.rmSync(specFile, { force: true }); // it holds the environment of claude
      throw err;
    }
  }

  async connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    const dir = this.dir(ref);
    const key = this.readKey(dir);
    if (key === null) throw new RunnerUnreachableError('No runner was started for this conversation');
    const auth = { key, dbGeneration: this.options.dbGeneration, sessionGeneration: ref.sessionGeneration, afterSeq };
    return RunnerLink.connect(this.endpoint(dir, key, instance), auth, handlers);
  }

  async isRunning(sessionId: number): Promise<boolean> {
    return this.isHeld(sessionId) || (await this.liveClaudes(sessionId)).length > 0;
  }

  async endOrphans(sessionId: number): Promise<boolean> {
    if (this.isHeld(sessionId)) return false;
    const pids = await this.liveClaudes(sessionId);
    for (const pid of pids) this.endTree(pid);
    return pids.length > 0;
  }

  hasStarted(ref: RunnerDirRef, instance: number): boolean {
    return this.processRecord(ref, instance) !== null;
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
    fs.rmSync(sessionDir(this.options.root, this.options.dbGeneration, sessionId), { recursive: true, force: true });
  }

  async stop(sessionId: number): Promise<void> {
    const root = sessionDir(this.options.root, this.options.dbGeneration, sessionId);
    const generations = fs.existsSync(root) ? fs.readdirSync(root).filter((entry) => /^[0-9]+$/.test(entry)).map(Number) : [];
    for (const sessionGeneration of generations) {
      const ref = { sessionId, sessionGeneration };
      const instance = Number(fs.readFileSync(path.join(this.dir(ref), RUNNER_FILES.instance), 'utf8'));
      const ignore = { onRecord: () => {}, onPartial: () => {}, onWork: () => {}, onClose: () => {} };
      try {
        const { link } = await this.connect(ref, instance, Number.MAX_SAFE_INTEGER, ignore);
        link.shutdown();
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err; // none is listening
      }
    }
  }

  storedSessionIds(): number[] {
    if (!fs.existsSync(this.options.root)) return [];
    const name = new RegExp(`^g${this.options.dbGeneration}-([0-9]+)$`);
    return fs.readdirSync(this.options.root).flatMap((entry) => {
      const id = name.exec(entry)?.[1];
      return id ? [Number(id)] : [];
    });
  }

  private isHeld(sessionId: number): boolean {
    return isLocked(path.join(sessionDir(this.options.root, this.options.dbGeneration, sessionId), RUNNER_FILES.lock));
  }

  /** The `claude`s any runner of this conversation recorded that are still the same processes. */
  private async liveClaudes(sessionId: number): Promise<number[]> {
    const root = sessionDir(this.options.root, this.options.dbGeneration, sessionId);
    if (!fs.existsSync(root)) return [];
    const records = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((entry) => /runner-[0-9]+\.json$/.test(entry))
      .map((entry) => JSON.parse(fs.readFileSync(path.join(root, entry), 'utf8')) as RunnerProcessRecord);
    if (records.length === 0) return [];
    const processes = await this.options.listProcesses();
    return records.flatMap(({ claudePid, claudeStartMs }) => {
      const same = processes.some((p) => (
        p.pid === claudePid && claudeStartMs !== null && p.startMs !== null && Math.abs(p.startMs - claudeStartMs) <= START_TOLERANCE_MS
      ));
      return same && claudePid !== null ? [claudePid] : [];
    });
  }

  private endTree(pid: number): void {
    if (this.options.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL'); // the runner starts claude as the leader of its group
    } catch {
      // It ended in between.
    }
  }

  private dir(ref: RunnerDirRef): string {
    return runnerDir(this.options.root, this.options.dbGeneration, ref);
  }

  private endpoint(dir: string, key: string, instance: number): string {
    return runnerEndpoint(this.options.platform, dir, key, instance, this.options.uid);
  }

  private processRecord(ref: RunnerDirRef, instance: number): RunnerProcessRecord | null {
    const file = path.join(this.dir(ref), RUNNER_FILES.process(instance));
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerProcessRecord) : null;
  }

  private readKey(dir: string): string | null {
    const file = path.join(dir, RUNNER_FILES.key);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
  }

  private ensureKey(dir: string): string {
    const existing = this.readKey(dir);
    if (existing !== null) return existing;
    const key = randomBytes(32).toString('hex');
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.key), key);
    return key;
  }

  private spec(request: LaunchRequest, dir: string, key: string, taskName: string | null): RunnerSpec {
    const { options } = this;
    if (options.platform !== 'win32') ensurePrivateSocketDir(unixSocketDir(options.uid), options.uid);
    return {
      protocol: RUNNER_PROTOCOL,
      sessionId: request.ref.sessionId,
      sessionGeneration: request.ref.sessionGeneration,
      dbGeneration: options.dbGeneration,
      instance: request.instance,
      endpoint: this.endpoint(dir, key, request.instance),
      cwd: request.cwd,
      command: options.claudeCommand,
      args: request.args,
      env: buildClaudeEnv(options.platform, options.env, request.configDir),
      launchSignature: request.launchSignature,
      ...options.timing,
      windowsTask: taskName && options.windows
        ? { name: taskName, schtasks: path.win32.join(options.windows.systemRoot, 'System32', 'schtasks.exe') }
        : null,
    };
  }

  private async start(command: string[], cwd: string, taskName: string | null): Promise<void> {
    const { platform, windows, cgroup } = this.options;
    if (platform === 'win32') {
      if (!windows || taskName === null) throw new Error('The Task Scheduler is needed to start a runner on Windows');
      return startByTask(windows, taskName, command, cwd);
    }
    const scope = cgroup ? await needsSystemdScope(cgroup) : { scope: false as const };
    const env = buildClaudeEnv(platform, this.options.env, null);
    return spawnDetached(scope.scope ? scopeCommand(command, scope.userManager) : command, cwd, env);
  }
}
