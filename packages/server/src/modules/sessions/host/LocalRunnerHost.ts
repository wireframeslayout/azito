import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { RUNNER_PROTOCOL, type RunnerSpec } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, ensurePrivateSocketDir, unixSocketDir } from '../../../shared/sessionRunner/sessionFiles';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { IRunnerHost, LaunchRequest } from './IRunnerHost';
import { RunnerDirectory, type RunnerDirectoryOptions } from './RunnerDirectory';
import { buildClaudeEnv, withDirectHost } from './runnerEnv';
import { needsSystemdScope, scopeCommand, spawnDetached, userRuntimeEnv, type CgroupProbe } from './posixLaunch';
import { SessionError } from '../Session';
import { runnerTaskName, startByTask, type WindowsTaskEnv } from './windowsLaunch';

export interface RunnerTiming {
  idleMs: number;
  hublessMs: number;
  maxOutputBytes: number;
}

export const DEFAULT_RUNNER_TIMING: RunnerTiming = { idleMs: 5 * 60_000, hublessMs: 10 * 60_000, maxOutputBytes: 20 * 1024 * 1024 };

export interface LocalRunnerHostOptions extends RunnerDirectoryOptions {
  env: Record<string, string | undefined>;
  guard: SecretFileGuard;
  runnerCommand: string[];
  claudeCommand: string[];
  timing: RunnerTiming;
  /** Linux only: how to tell whether a restart of the hub would take the runner with it. */
  cgroup?: CgroupProbe;
  /** Windows only. */
  windows?: WindowsTaskEnv;
}

export class LocalRunnerHost extends RunnerDirectory implements IRunnerHost {
  constructor(private readonly options: LocalRunnerHostOptions) {
    super(options);
  }

  async launch(request: LaunchRequest): Promise<void> {
    const dir = this.dir(request.ref);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = this.ensureKey(dir);
    const name = this.options.platform === 'win32' ? runnerTaskName(dir, request.instance) : null;
    const specFile = path.join(dir, RUNNER_FILES.spec(request.instance));
    // No secret in it (it names a variable of the environment); a file, because a `.cmd` shim cannot be given JSON.
    const mcpFile = request.mcp && path.join(dir, RUNNER_FILES.mcpConfig);
    if (mcpFile) this.options.guard.writeSecretFile(mcpFile, request.mcp!.config);
    this.options.guard.writeSecretFile(specFile, JSON.stringify(this.spec(request, mcpFile, dir, key, name)));
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.instance), String(request.instance));
    // Until the runner replaces it, what this start did is not known.
    const record = path.join(dir, RUNNER_FILES.process(request.instance));
    const none = { pid: null, startMs: null, claudePid: null, claudeStartMs: null };
    this.options.guard.writeSecretFile(record, JSON.stringify({ ...none, pending: true }));
    try {
      await this.start([...this.options.runnerCommand, specFile], request.cwd, name, path.join(dir, RUNNER_FILES.log));
    } catch (err) {
      fs.rmSync(specFile, { force: true }); // it holds the environment of claude
      this.options.guard.writeSecretFile(record, JSON.stringify(none));
      throw err;
    }
  }

  private ensureKey(dir: string): string {
    const existing = this.readKey(dir);
    if (existing !== null) return existing;
    const key = randomBytes(32).toString('hex');
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.key), key);
    return key;
  }

  private spec(request: LaunchRequest, mcpFile: string | null, dir: string, key: string, taskName: string | null): RunnerSpec {
    const { options } = this;
    if (options.platform !== 'win32') ensurePrivateSocketDir(unixSocketDir(options.uid), options.uid);
    const env = buildClaudeEnv(options.platform, options.env, request.configDir);
    return {
      protocol: RUNNER_PROTOCOL,
      sessionId: request.ref.sessionId,
      sessionGeneration: request.ref.sessionGeneration,
      dbGeneration: options.dbGeneration,
      instance: request.instance,
      endpoint: this.endpoint(dir, key, request.instance),
      cwd: request.cwd,
      command: options.claudeCommand,
      args: mcpFile ? [...request.args, '--mcp-config', mcpFile] : request.args,
      env: request.mcp ? { ...withDirectHost(options.platform, env, request.mcp.directHost), ...request.mcp.env } : env,
      launchSignature: request.launchSignature,
      outputFrom: request.outputFrom,
      ...options.timing,
      windowsTask: taskName && options.windows
        ? { name: taskName, schtasks: path.win32.join(options.windows.systemRoot, 'System32', 'schtasks.exe') }
        : null,
    };
  }

  private async start(command: string[], cwd: string, taskName: string | null, logFile: string): Promise<void> {
    const { platform, windows, cgroup, uid } = this.options;
    if (platform === 'win32') {
      if (!windows || taskName === null) throw new Error('The Task Scheduler is needed to start a runner on Windows');
      return startByTask(windows, taskName, command, cwd);
    }
    const decision = cgroup ? await needsSystemdScope(cgroup) : { scope: false as const };
    if ('refused' in decision) throw new SessionError(502, 'start_failed', decision.refused);
    const env = buildClaudeEnv(platform, this.options.env, null);
    if (!decision.scope) return spawnDetached(command, cwd, env, logFile);
    const scoped = decision.userManager ? { ...env, ...userRuntimeEnv(env, uid) } : env;
    return spawnDetached(scopeCommand(command, decision.userManager), cwd, scoped, logFile);
  }
}
