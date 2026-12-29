import fs from 'fs';
import { persistedWindowsEnv } from '../shared/os/windowsEnvVar';
import path from 'path';
import { runCommandSpec, runHostOf } from '../shared/exec/runCommandSpec';
import { listProcessesWith } from '../shared/os/processList';
import type { HostEnv } from '../shared/os/hostEnv';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { sessionDir, type RunnerDirRef } from '../shared/sessionRunner/sessionFiles';
import type { RunnerRelayQuery } from '../shared/sessionRunner/agentWire';
import { LocalRunnerHost, type LocalRunnerHostOptions, type RunnerTiming } from '../modules/sessions/host/LocalRunnerHost';
import type { LaunchRequest } from '../modules/sessions/host/IRunnerHost';
import type { CgroupProbe } from '../modules/sessions/host/posixLaunch';
import type { WindowsTaskEnv } from '../modules/sessions/host/windowsLaunch';
import { processInspector } from '../modules/sessions/host/processInspect';
import { SessionError } from '../modules/sessions/Session';
import { splitCommandLine } from '../modules/sessions/host/commandLine';
import { claudeHostHarness, claudeProcesses } from '../modules/sessions/host/harness/claudeHostHarness';
import { endProcesses } from '../modules/sessions/host/endProcesses';
import type { ProcessId } from '../shared/sessionRunner/processTree';
import { localAgentHomesFromEnv } from '../modules/agents/agentHomes';

export interface RunnerScope {
  hubId: string;
  dbGeneration: number;
}

export interface AgentRunnersDeps {
  hostEnv: HostEnv;
  env: Record<string, string | undefined>;
  guard: SecretFileGuard;
  runnerCommand: string[];
  claudeCommand: string[];
  uid: number;
  /** How to tell whether a restart of the agent would take a runner with it (systemd); null where it cannot. */
  cgroup: CgroupProbe | null;
  /** Why a runner started now would end when this user logs out, or null. */
  logoutEndsRunners(): Promise<string | null>;
  /** Windows: the Task Scheduler of this machine, which starts a runner as a task of its own. */
  windows?: WindowsTaskEnv;
}

/** A runner host of this machine with what only the relay needs: where a start listens. */
class RunnersOfHub extends LocalRunnerHost {
  keyOf(ref: RunnerDirRef): string | null {
    return this.readKey(this.dir(ref));
  }

  endpointOf(ref: RunnerDirRef, instance: number): string | null {
    const dir = this.dir(ref);
    const key = this.readKey(dir);
    return key === null ? null : this.endpoint(dir, key, instance);
  }
}

/**
 * The session runners of an agent server: the hub's own runner host, on this machine's files. Each hub installation and
 * database generation has a folder of its own, outside the agent's install folder (which an uninstall removes whole).
 */
export class AgentRunners {
  constructor(private readonly deps: AgentRunnersDeps) {}

  /** Built for each request: it holds no state. */
  host(scope: RunnerScope, known: Pick<LocalRunnerHostOptions, 'conversationIds'> = { conversationIds: () => [] }, timing?: RunnerTiming): RunnersOfHub {
    const { deps } = this;
    const run = runHostOf(deps.hostEnv);
    return new RunnersOfHub({
      root: this.root(scope),
      dbGeneration: scope.dbGeneration,
      platform: deps.hostEnv.platform,
      uid: deps.uid,
      env: deps.env,
      guard: deps.guard,
      runnerCommand: deps.runnerCommand,
      // Claude Code only: a hub does not say which harness a conversation is of.
      harnessesOf: () => [claudeProcesses],
      hostHarnessOf: () => claudeHostHarness(deps.claudeCommand),
      timing: timing ?? { idleMs: 0, hublessMs: 0, hublessWorkMs: 0, maxOutputBytes: 0 },
      ...(deps.cgroup ? { cgroup: deps.cgroup } : {}),
      // Outside the agent's own (protected) folder, and a mode means nothing to Windows.
      ...(deps.windows ? { windows: deps.windows, protectedRoot: this.protectedRoot() } : {}),
      listProcesses: () => listProcessesWith(deps.hostEnv.platform, (spec) => runCommandSpec(spec, run)),
      inspect: processInspector(deps.hostEnv.platform, deps.uid, (spec) => runCommandSpec(spec, run)),
      ...known,
    });
  }

  private protectedRoot(): string {
    return path.join(this.deps.hostEnv.homeDir, '.azito', 'agent-sessions');
  }

  private root(scope: RunnerScope): string {
    return path.join(this.protectedRoot(), scope.hubId);
  }

  /**
   * The configuration folder of this agent's own environment (the one its conversation reader looks in too), or null when
   * it names none and `~/.claude` is the one.
   */
  async claudeHome(): Promise<{ configDir: string | null; persisted: string | null }> {
    const { hostEnv } = this.deps;
    const persisted = hostEnv.platform === 'win32'
      ? await persistedWindowsEnv((spec) => runCommandSpec(spec, runHostOf(hostEnv)), hostEnv.systemRoot!, 'CLAUDE_CONFIG_DIR')
      : null;
    return { configDir: this.claudeConfigDir, persisted };
  }

  get claudeConfigDir(): string | null {
    return localAgentHomesFromEnv(this.deps.env).claudeConfigDir;
  }

  /** The conversations with files here. */
  async stored(scope: RunnerScope): Promise<number[]> {
    return this.host(scope).storedSessionIds();
  }

  /** Rejects with the reason when a runner started here now could not be kept. */
  async ready(scope: RunnerScope): Promise<void> {
    this.host(scope);
    const refused = await this.deps.logoutEndsRunners();
    if (refused) throw new SessionError(409, 'linger_required', refused);
  }

  /**
   * Ends the `claude` of a terminal window, and what runs below it. Only what still is the process that was seen and still is
   * a `claude` with one of these conversations open: nothing else is ended at anyone's word.
   */
  async endClaudes(conversationIds: readonly string[], processes: readonly ProcessId[]): Promise<void> {
    const { hostEnv } = this.deps;
    const list = () => listProcessesWith(hostEnv.platform, (spec) => runCommandSpec(spec, runHostOf(hostEnv)));
    const ids = new Set(conversationIds);
    const claudes = (await list()).filter((p) => {
      const argv = splitCommandLine(hostEnv.platform, p.commandLine);
      return claudeProcesses.isProcess(argv) && claudeProcesses.opensConversation(argv, ids);
    });
    await endProcesses(list, processes.filter((wanted) => claudes.some((p) => p.pid === wanted.pid)));
  }

  /** Starts a runner; answers why it was started without the hub's tools although they were given, or null. */
  async launch(scope: RunnerScope, timing: RunnerTiming, request: Omit<LaunchRequest, 'toolsUnavailable'>): Promise<string | null> {
    await this.ready(scope);
    let toolsUnavailable: string | null = null;
    // A function cannot come over the wire: what it is told is answered instead.
    const complete = {
      ...request, configDir: request.configDir ?? this.claudeConfigDir, toolsUnavailable: (reason: string): void => { toolsUnavailable = reason; },
    };
    await this.host(scope, undefined, timing).launch(complete);
    return toolsUnavailable;
  }

  /** The `--mcp-config` file of a conversation's CLI window, with its key; only its owner reads it. */
  writeCliTools(scope: RunnerScope, sessionId: number, content: string): string {
    this.host(scope);
    const dir = sessionDir(this.root(scope), scope.dbGeneration, sessionId);
    // May be the first thing written there; a mode means nothing to Windows.
    if (this.deps.hostEnv.platform === 'win32') this.deps.guard.ensureProtectedDir(this.protectedRoot());
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'cli-mcp.json');
    this.deps.guard.writeSecretFile(file, content);
    return file;
  }

  endpointOf({ hubId, dbGeneration, sessionId, sessionGeneration, instance }: RunnerRelayQuery): string | null {
    return this.host({ hubId, dbGeneration }).endpointOf({ sessionId, sessionGeneration }, instance);
  }
}

