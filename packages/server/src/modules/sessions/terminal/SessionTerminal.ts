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
import { HubStoppingError, type StopGate } from '../stopGate';
import { buildCliLaunch } from './cliLaunch';
import type { CliToolsFor } from './cliTools';
import { windowProcesses } from './windowProcesses';
import { WindowLeftError, type ISessionTerminal, type TerminalWindow } from './ISessionTerminal';

export interface SessionTerminalDeps {
  windowRepo: IWindowRepository;
  muxDriverRegistry: MuxDriverRegistry;
  serverRepo: IServerRepository;
  serverIsolationMutex: KeyedMutex;
  transportFactory: TransportFactory;
  uiTokenEnv(server: ServerConfig): Record<string, string>;
  claudeCommand: string[];
  cliTools: CliToolsFor;
  warn(message: string): void;
  /** A window was made or closed: the screens list them again. */
  windowsChanged(serverName: string): void;
}

export class SessionTerminal implements ISessionTerminal {
  /**
   * `gate` is asked about every answer of a machine here too, not only about the answers of this object: windows are written
   * down and removed in between.
   */
  constructor(private readonly deps: SessionTerminalDeps, private readonly gate: StopGate) {}

  async open(session: Session, server: ServerConfig, resume: boolean, name: string, opened: (windowId: number) => void): Promise<void> {
    const launch = buildCliLaunch(session, resume, this.deps.claudeCommand, this.deps.cliTools(session));
    const profile = this.deps.transportFactory.hostProfileFor(server);
    const files = () => this.gate.object(this.transport(server).files());
    // A Windows host starts it as the window's first pane; any other types it into the window's shell (#371).
    const program = workerStartsAsProgram(profile) ? await programFor(launch, session.cwd, files) : null;
    const lock = { serverIsolationMutex: this.deps.serverIsolationMutex, serverRepo: this.deps.serverRepo };
    const created = await createPlainWindow(this.deps.uiTokenEnv, lock, server, async (fresh, env) => {
      const driver = this.driver(fresh);
      const options = { extraEnv: env, exactName: true, ...(program ? { program } : {}) };
      // A server may have two muxes, each with its own workspace of this name: the new window goes to the default one.
      const exists = (await driver.listWorkspacesStrict(fresh))
        .some((workspace) => workspace.name === chatWorkspaceName && (workspace.kind ?? fresh.defaultMux) === fresh.defaultMux);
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
      // A stopping hub writes and clears nothing: the next one finds the window by what is written, or by its name.
      if (err instanceof HubStoppingError) throw err;
      // The reason stays the answer, whatever the clearing up does. The row goes only when the window has.
      if (await this.leftAfterClosing(created.server, ref)) throw new WindowLeftError(err);
      if (windowId !== null) this.deps.windowRepo.remove(windowId);
      this.deps.windowsChanged(server.name);
      throw err;
    }
  }

  async locate(session: Session, server: ServerConfig, name: string): Promise<number | null> {
    // In whichever mux it was made: the default may have been changed since.
    const [found] = (await this.driver(server).listWorkspacesStrict(server))
      .filter((workspace) => workspace.name === chatWorkspaceName)
      .flatMap((workspace) => workspace.windows.filter((window) => window.name === name).map((window) => ({ window, kind: workspace.kind ?? 'tmux' })));
    if (!found) return null;
    const ref = found.window.ref ?? { kind: found.kind, workspace: chatWorkspaceName, window: found.window.name };
    const windowId = this.addRow(session, server, ref);
    this.deps.windowsChanged(server.name);
    return windowId;
  }

  async exists(server: ServerConfig, windowId: number): Promise<boolean> {
    const window = this.deps.windowRepo.findById(windowId);
    return window !== undefined && window !== null && !window.sleeping && this.present(server, refOf(window));
  }

  /** Whether the mux has the window. Rejects when it does not answer: "not there" is said only when that is certain. */
  private async present(server: ServerConfig, ref: MuxRef): Promise<boolean> {
    const driver = this.driver(server);
    if (await driver.windowExists(server, ref)) return true;
    // The other muxes reject when they cannot be asked. tmux answers false, so its strict listing says whether that is
    // certain (it takes a machine with no tmux server or socket left as holding nothing).
    if (ref.kind !== 'tmux') return false;
    const listed = await driver.listWorkspacesStrict(server);
    return listed.some((workspace) => (workspace.kind ?? 'tmux') === 'tmux' && workspace.name === ref.workspace
      && workspace.windows.some((window) => window.name === ref.window));
  }

  async find(server: ServerConfig, windowId: number, conversationIds: readonly string[]): Promise<TerminalWindow | null> {
    const window = this.deps.windowRepo.findById(windowId);
    if (!window) return null;
    const driver = this.driver(server);
    const ref = refOf(window);
    if (!(await driver.windowExists(server, ref))) return null;
    const panes: (number | null)[] = [];
    for (const pane of await driver.listPanesByRef(server, ref)) panes.push(await driver.panePidByHandle(server, pane.handle));
    const transport = this.transport(server);
    const platform = this.deps.transportFactory.hostProfileFor(server)?.platform ?? 'linux';
    return { windowId, ...windowProcesses(platform, await transport.listProcesses(), panes, new Set(conversationIds)) };
  }

  async end(server: ServerConfig, processes: readonly ProcessId[]): Promise<void> {
    // A conversation is on the hub's own machine; an agent server's is ended through its agent when it can have one.
    if (server.type !== 'local') throw new Error(`Processes on ${server.name} cannot be ended from here`);
    const transport = this.transport(server);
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

  /** Closes a window that was not finished; true when it is still there, or that cannot be told. */
  private async leftAfterClosing(server: ServerConfig, ref: MuxRef): Promise<boolean> {
    const driver = this.driver(server);
    const warn = (what: string, err: unknown): void => this.deps.warn(`[sessions] a CLI window that was not finished ${what}: ${err instanceof Error ? err.message : String(err)}`);
    const failed = (what: string) => (err: unknown): void => {
      if (err instanceof HubStoppingError) throw err;
      warn(what, err);
    };
    await driver.closeWindow(server, ref).catch(failed('could not be closed'));
    return driver.windowExists(server, ref).catch((err: unknown) => {
      failed('could not be looked for')(err);
      return true;
    });
  }

  private addRow(session: Session, server: ServerConfig, ref: MuxRef): number {
    const windowId = this.deps.windowRepo.add({
      ownerType: 'project', projectId: session.projectId, taskId: null, serverName: server.name,
      tmuxTarget: muxWindowTarget(ref), muxRef: ref, label: session.title ?? `chat ${session.id}`, isPrimary: false,
      windowType: 'agent', workerType: 'claude', workerModel: session.model, agentSessionId: session.harnessSessionId,
      launchCommand: null, workingDirectory: session.cwd, paneLayout: null, sleeping: false,
    });
    // Named after the chat, as a name a person gave: the title a shell or the CLI puts on the pane does not replace it.
    this.deps.windowRepo.update(windowId, { labelSource: 'user' });
    return windowId;
  }

  private driver(server: ServerConfig): IMuxClient {
    return this.gate.object(this.deps.muxDriverRegistry.resolve(server));
  }

  private transport(server: ServerConfig) {
    return this.gate.object(this.deps.transportFactory.getTransport(server));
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
