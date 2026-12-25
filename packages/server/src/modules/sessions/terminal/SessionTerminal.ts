import { muxRefFromTmuxTarget, type MuxRef } from '@azito/shared';
import { chatWorkspaceName } from '../../../shared/resourceNames';
import { changeDirectoryLine } from '../../../shared/os/changeDirectoryLine';
import { shellDialectFor } from '../../../shared/os/shellDialect';
import { livingTree, type ProcessId } from '../../../shared/sessionRunner/processTree';
import type { KeyedMutex } from '../../../shared/keyedMutex';
import { programFor } from '../../agents/workerProgram';
import { renderLaunchLine } from '../../agents/WorkerLaunch';
import { workerStartsAsProgram } from '../../../shared/os/hostFeature';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { createPlainWindow } from '../../tasks/execution/WindowRotation';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import type { IMuxClient } from '../../tmux/IMuxClient';
import { muxWindowTarget } from '../../tmux/muxWindowTarget';
import type { IWindowRepository, Window } from '../../windows/Window';
import type { Session } from '../Session';
import { buildCliLaunch } from './cliLaunch';
import { windowProcesses } from './windowProcesses';
import type { ISessionTerminal, TerminalWindow } from './ISessionTerminal';

export interface SessionTerminalDeps {
  windowRepo: IWindowRepository;
  muxDriverRegistry: MuxDriverRegistry;
  serverRepo: IServerRepository;
  serverIsolationMutex: KeyedMutex;
  transportFactory: TransportFactory;
  uiTokenEnv(server: ServerConfig): Record<string, string>;
  claudeCommand: string[];
  /** A window was made or closed: the screens list them again. */
  windowsChanged(serverName: string): void;
}

export class SessionTerminal implements ISessionTerminal {
  constructor(private readonly deps: SessionTerminalDeps) {}

  async open(session: Session, server: ServerConfig, resume: boolean, name: string, opened: (windowId: number) => void): Promise<void> {
    const launch = buildCliLaunch(session, resume, this.deps.claudeCommand);
    const profile = this.deps.transportFactory.hostProfileFor(server);
    const files = () => this.deps.transportFactory.getTransport(server).files();
    // A Windows host starts it as the window's first pane; any other types it into the window's shell (#371).
    const program = workerStartsAsProgram(profile) ? await programFor(launch, session.cwd, files) : null;
    const lock = { serverIsolationMutex: this.deps.serverIsolationMutex, serverRepo: this.deps.serverRepo };
    const created = await createPlainWindow(this.deps.uiTokenEnv, lock, server, async (fresh, env) => {
      const driver = this.driver(fresh);
      const options = { extraEnv: env, exactName: true, ...(program ? { program } : {}) };
      const exists = (await driver.listWorkspacesStrict(fresh)).some((workspace) => workspace.name === chatWorkspaceName);
      return exists
        ? driver.openWindow(fresh, chatWorkspaceName, name, options).then(toCreated)
        : driver.openWorkspace(fresh, chatWorkspaceName, { ...options, windowName: name }).then(toCreated);
    });
    const driver = this.driver(created.server);
    const ref = created.ref!;
    let windowId: number | null = null;
    try {
      windowId = this.addRow(session, server, ref);
      this.deps.windowsChanged(server.name);
      // Written down before the CLI is in it: whatever happens next, the window is known to be this conversation's.
      opened(windowId);
      if (!program) {
        const dialect = shellDialectFor(profile);
        const line = `${await changeDirectoryLine(files, dialect, session.cwd)} && ${renderLaunchLine(launch, dialect)}`;
        await driver.sendKeysToHandle(created.server, await driver.resolvePane(created.server, ref, 1), [line, 'Enter']);
      }
    } catch (err) {
      await driver.closeWindow(created.server, ref);
      if (windowId !== null) this.deps.windowRepo.remove(windowId);
      throw err;
    }
  }

  async locate(session: Session, server: ServerConfig, name: string): Promise<number | null> {
    const workspace = (await this.driver(server).listWorkspacesStrict(server)).find((w) => w.name === chatWorkspaceName);
    const found = workspace?.windows.find((window) => window.name === name);
    if (!found) return null;
    const windowId = this.addRow(session, server, found.ref ?? { kind: 'tmux', workspace: chatWorkspaceName, window: found.name });
    this.deps.windowsChanged(server.name);
    return windowId;
  }

  async find(server: ServerConfig, windowId: number, conversationIds: readonly string[]): Promise<TerminalWindow | null> {
    const window = this.deps.windowRepo.findById(windowId);
    if (!window) return null;
    const driver = this.driver(server);
    const ref = refOf(window);
    if (!(await driver.windowExists(server, ref))) return null;
    const panes: (number | null)[] = [];
    for (const pane of await driver.listPanesByRef(server, ref)) panes.push(await driver.panePidByHandle(server, pane.handle));
    const transport = this.deps.transportFactory.getTransport(server);
    const platform = this.deps.transportFactory.hostProfileFor(server)?.platform ?? 'linux';
    return { windowId, ...windowProcesses(platform, await transport.listProcesses(), panes, new Set(conversationIds)) };
  }

  async end(server: ServerConfig, processes: readonly ProcessId[]): Promise<void> {
    // A conversation is on the hub's own machine; an agent server's is ended through its agent when it can have one.
    if (server.type !== 'local') throw new Error(`Processes on ${server.name} cannot be ended from here`);
    const transport = this.deps.transportFactory.getTransport(server);
    const left = async () => livingTree(await transport.listProcesses(), [...processes], START_TOLERANCE_MS);
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      // Looked at again each time: an ID is signalled only while it is still the process that was seen.
      for (const p of await left()) signalProcess(p.pid, signal);
      const deadline = Date.now() + END_WAIT_MS;
      while ((await left()).length > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, END_POLL_MS));
      if ((await left()).length === 0) return;
    }
    throw new Error('The claude in the window did not end');
  }

  async close(server: ServerConfig, windowId: number): Promise<void> {
    const window = this.deps.windowRepo.findById(windowId);
    if (!window) return;
    const driver = this.driver(server);
    const result = await driver.closeWindow(server, refOf(window));
    if (await driver.windowExists(server, refOf(window))) {
      throw new Error(`The window of the conversation could not be closed: ${result.stderr || result.stdout}`);
    }
    this.deps.windowRepo.remove(window.id);
    this.deps.windowsChanged(server.name);
  }

  private addRow(session: Session, server: ServerConfig, ref: MuxRef): number {
    const label = session.title ?? `chat ${session.id}`;
    const windowId = this.deps.windowRepo.add({
      ownerType: 'project', projectId: session.projectId, taskId: null, serverName: server.name,
      tmuxTarget: muxWindowTarget(ref), muxRef: ref, label, isPrimary: false,
      windowType: 'agent', workerType: 'claude', workerModel: session.model, agentSessionId: session.harnessSessionId,
      launchCommand: null, workingDirectory: session.cwd, paneLayout: null, sleeping: false,
    });
    // As a name a person gave: an automatic label gives way to the pane's title (the host's name until the CLI sets its own).
    this.deps.windowRepo.update(windowId, { label, labelSource: 'user' });
    return windowId;
  }

  private driver(server: ServerConfig): IMuxClient {
    return this.deps.muxDriverRegistry.resolve(server);
  }
}

/** The same tolerance as for a runner's processes: a start time within this is the same process. */
const START_TOLERANCE_MS = 5000;
const END_WAIT_MS = 5000;
const END_POLL_MS = 100;

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // It ended in between.
  }
}

const refOf = (window: Window) => window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);

function toCreated(created: Awaited<ReturnType<IMuxClient['openWindow']>>) {
  return { result: created.result, windowName: created.windowName ?? created.ref.window, ref: created.ref };
}
