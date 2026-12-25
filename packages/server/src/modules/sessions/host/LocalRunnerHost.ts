import { randomBytes } from 'crypto';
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
    await this.start([...this.options.runnerCommand, specFile], request.cwd, name);
  }

  async connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    const dir = this.dir(ref);
    const key = this.readKey(dir);
    if (key === null) throw new RunnerUnreachableError('No runner was started for this conversation');
    const auth = { key, dbGeneration: this.options.dbGeneration, sessionGeneration: ref.sessionGeneration, afterSeq };
    return RunnerLink.connect(this.endpoint(dir, key, instance), auth, handlers);
  }

  async isRunning(ref: RunnerDirRef, instance: number): Promise<boolean> {
    const record = this.processRecord(ref, instance);
    if (!record) return false;
    const processes = await this.options.listProcesses();
    const lives = (pid: number | null, startMs: number | null): boolean => processes.some((p) => (
      p.pid === pid && startMs !== null && p.startMs !== null && Math.abs(p.startMs - startMs) <= START_TOLERANCE_MS
    ));
    return lives(record.pid, record.startMs) || lives(record.claudePid, record.claudeStartMs);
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

  storedSessionIds(): number[] {
    if (!fs.existsSync(this.options.root)) return [];
    const name = new RegExp(`^g${this.options.dbGeneration}-([0-9]+)$`);
    return fs.readdirSync(this.options.root).flatMap((entry) => {
      const id = name.exec(entry)?.[1];
      return id ? [Number(id)] : [];
    });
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
    return spawnDetached(scope.scope ? scopeCommand(command, scope.userManager) : command, cwd);
  }
}
