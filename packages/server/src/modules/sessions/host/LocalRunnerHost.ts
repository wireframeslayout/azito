import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { RUNNER_PROTOCOL, type RunnerSpec } from '../../../shared/sessionRunner/protocol';
import { RUNNER_FILES, ensurePrivateSocketDir, unixSocketDir } from '../../../shared/sessionRunner/sessionFiles';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { IRunnerHost, LaunchRequest } from './IRunnerHost';
import { RunnerDirectory, type RunnerDirectoryOptions } from './RunnerDirectory';
import type { HostHarness } from './harness/HostHarness';
import { buildRunnerEnv, withDirectHost } from './runnerEnv';
import { needsSystemdScope, scopeCommand, spawnDetached, userRuntimeEnv, type CgroupProbe } from './posixLaunch';
import { SessionError } from '../Session';
import { isSafeForCmd } from '../../agents/WorkerLaunch';
import { runnerTaskName, startByTask, type WindowsTaskEnv } from './windowsLaunch';

export interface RunnerTiming {
  idleMs: number;
  hublessMs: number;
  hublessWorkMs: number;
  maxOutputBytes: number;
}

export const DEFAULT_RUNNER_TIMING: RunnerTiming = { idleMs: 5 * 60_000, hublessMs: 10 * 60_000, hublessWorkMs: 24 * 60 * 60_000, maxOutputBytes: 20 * 1024 * 1024 };

export interface LocalRunnerHostOptions extends RunnerDirectoryOptions {
  env: Record<string, string | undefined>;
  guard: SecretFileGuard;
  runnerCommand: string[];
  /** The harness a start of the conversation runs; rejects for one this version does not have. */
  hostHarnessOf(sessionId: number): HostHarness;
  timing: RunnerTiming;
  /** Linux only: how to tell whether a restart of the hub would take the runner with it. */
  cgroup?: CgroupProbe;
  /** Windows only. */
  windows?: WindowsTaskEnv;
  /** Windows only: the folder that is kept to the user, with what is below it; `root` when not given. */
  protectedRoot?: string;
}

export class LocalRunnerHost extends RunnerDirectory implements IRunnerHost {
  constructor(private readonly options: LocalRunnerHostOptions) {
    super(options);
  }

  async launch(request: LaunchRequest): Promise<void> {
    // Before anything is written.
    const harness = this.options.hostHarnessOf(request.ref.sessionId);
    const dir = this.dir(request.ref);
    // Before anything is written below it, also where it was made before.
    if (this.options.platform === 'win32') this.options.guard.ensureProtectedDir(this.options.protectedRoot ?? this.options.root);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = this.ensureKey(dir);
    const name = this.options.platform === 'win32' ? runnerTaskName(dir, request.instance) : null;
    // What an earlier start that never got to read its spec left (it holds the environment): every one has been seen to end,
    // and this one has written nothing yet. On Windows the file a spec is written to before it is renamed can be left too.
    for (const name of fs.readdirSync(dir)) if (/^(spec-[0-9]+\.json|\.spec-[0-9]+\.json\..+\.tmp)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    const specFile = path.join(dir, RUNNER_FILES.spec(request.instance));
    const mcpFile = this.writeToolsConfig(dir, request);
    this.options.guard.writeSecretFile(specFile, JSON.stringify(this.spec(harness, request, mcpFile, dir, key, name)));
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.instance), String(request.instance));
    // Until the runner replaces it, what this start did is not known.
    const record = path.join(dir, RUNNER_FILES.process(request.instance));
    const none = { pid: null, startMs: null, claudePid: null, claudeStartMs: null };
    this.options.guard.writeSecretFile(record, JSON.stringify({ ...none, pending: true }));
    try {
      await this.start([...this.options.runnerCommand, specFile], request.cwd, name, path.join(dir, RUNNER_FILES.log));
    } catch (err) {
      fs.rmSync(specFile, { force: true }); // it holds the environment of the harness
      this.options.guard.writeSecretFile(record, JSON.stringify(none));
      throw err;
    }
  }

  /**
   * The `--mcp-config` file: no secret in it (it names a variable of the environment), and a file because a `.cmd` shim
   * cannot be given JSON. Null when there are no tools or the file cannot be given: a conversation starts without them.
   */
  private writeToolsConfig(dir: string, request: LaunchRequest): string | null {
    if (request.mcp === null) return null;
    const file = path.join(dir, RUNNER_FILES.mcpConfig);
    // As for the CLI: cmd.exe runs a `.cmd` shim and would read such characters of the path again.
    if (this.options.platform === 'win32' && !isSafeForCmd(file)) {
      request.toolsUnavailable(`cmd.exe cannot be given the path ${file}`);
      return null;
    }
    try {
      this.options.guard.writeSecretFile(file, request.mcp.config);
      return file;
    } catch (err) {
      request.toolsUnavailable(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  /**
   * On Windows a runner deletes its own task when it ends; one that was killed did not. The tasks of this conversation's
   * starts go first: while one cannot be removed, the files that name it are kept and it is tried again.
   */
  override async remove(sessionId: number): Promise<void> {
    this.assertRemovable(sessionId);
    const { platform, windows } = this.options;
    if (platform === 'win32' && windows) {
      for (const { id } of this.records(sessionId)) {
        const name = runnerTaskName(this.dir({ sessionId, sessionGeneration: id.generation }), id.instance);
        try {
          if ((await windows.client.query(name)).exists) await windows.client.delete(name);
        } catch (err) {
          console.warn(`[sessions] conversation ${sessionId}: its task ${name} could not be removed, its files are kept: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      }
    }
    await super.remove(sessionId);
  }

  private ensureKey(dir: string): string {
    const existing = this.readKey(dir);
    if (existing !== null) return existing;
    const key = randomBytes(32).toString('hex');
    this.options.guard.writeSecretFile(path.join(dir, RUNNER_FILES.key), key);
    return key;
  }

  private spec(harness: HostHarness, request: LaunchRequest, mcpFile: string | null, dir: string, key: string, taskName: string | null): RunnerSpec {
    const { options } = this;
    if (options.platform !== 'win32') ensurePrivateSocketDir(unixSocketDir(options.uid), options.uid);
    const own = { ...harness.env(options.platform, options.env, request.configDir), ...request.env };
    // What goes there carries the UI token: not through a proxy.
    const env = request.env.AZITO_URL ? withDirectHost(options.platform, own, new URL(request.env.AZITO_URL).hostname) : own;
    return {
      protocol: RUNNER_PROTOCOL,
      sessionId: request.ref.sessionId,
      sessionGeneration: request.ref.sessionGeneration,
      dbGeneration: options.dbGeneration,
      instance: request.instance,
      endpoint: this.endpoint(dir, key, request.instance),
      cwd: request.cwd,
      harness: harness.name,
      command: harness.command,
      args: mcpFile === null ? request.args : [...request.args, ...harness.toolsArgs(mcpFile)],
      env: mcpFile === null || request.mcp === null ? env : { ...withDirectHost(options.platform, env, request.mcp.directHost), ...request.mcp.env },
      launchSignature: request.launchSignature,
      outputFrom: request.outputFrom,
      schedulesUnknown: request.schedulesUnknown,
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
    const env = buildRunnerEnv(platform, this.options.env);
    if (!decision.scope) return spawnDetached(command, cwd, env, logFile);
    const scoped = decision.userManager ? { ...env, ...userRuntimeEnv(env, uid) } : env;
    return spawnDetached(scopeCommand(command, decision.userManager), cwd, scoped, logFile);
  }
}
