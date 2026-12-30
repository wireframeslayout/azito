import { muxRefFromTmuxTarget, type MuxRef, type PaneHandle } from '@azito/shared';
import { ISOLATION_MASKED_ENV } from '../../../shared/auth/isolationMaskedEnv';
import { chatWorkspaceName } from '../../../shared/resourceNames';
import { changeDirectoryLine } from '../../../shared/os/changeDirectoryLine';
import { shellDialectFor } from '../../../shared/os/shellDialect';
import type { ProcessId } from '../../../shared/sessionRunner/processTree';
import type { KeyedMutex } from '../../../shared/keyedMutex';
import { programFor } from '../../agents/workerProgram';
import { renderLaunchLine } from '../../agents/WorkerLaunch';
import { workerStartsAsProgram } from '../../../shared/os/hostFeature';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { createPlainWindow } from '../../tasks/execution/WindowRotation';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import type { IMuxClient, PaneProgram } from '../../tmux/IMuxClient';
import { muxWindowTarget } from '../../tmux/muxWindowTarget';
import type { IWindowRepository, Window } from '../../windows/Window';
import type { Session } from '../Session';
import { HubStoppingError, type StopGate } from '../stopGate';
import type { ClaudeFolderOf } from '../claudeFolder';
import type { HarnessTerminal } from '../harness/ConversationHarness';
import { conversationHarness, terminalOf } from '../harness/conversationHarnesses';
import { endProcesses } from '../host/endProcesses';
import type { CliToolsFor } from './cliTools';
import { claudesInWindow, windowProcesses } from './windowProcesses';
import { WindowLeftError, type ISessionTerminal, type TerminalWindow, type WindowInspection } from './ISessionTerminal';

export interface SessionTerminalDeps {
  windowRepo: IWindowRepository;
  muxDriverRegistry: MuxDriverRegistry;
  serverRepo: IServerRepository;
  serverIsolationMutex: KeyedMutex;
  transportFactory: TransportFactory;
  uiTokenEnv(server: ServerConfig): Record<string, string>;
  claudeCommand: string[];
  claudeFolder: ClaudeFolderOf;
  /** Has the folder accepted in the file the CLI reads (the harness's `trustFolder`). */
  trustFolder(terminal: HarnessTerminal, server: ServerConfig, folder: string, configDir: string | null): ReturnType<HarnessTerminal['trustFolder']>;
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
    const terminal = terminalOf(session.harness);
    const folder = await terminal.folderOf(this.deps, server);
    const profile = this.deps.transportFactory.hostProfileFor(server);
    const launch = terminal.launch(session, resume, this.deps.claudeCommand, await this.deps.cliTools(session), folder, {
      platform: profile?.platform ?? null, serverType: server.type, ownerType: 'project',
    });
    await this.acceptFolder(terminal, server, session.cwd, session.configDir ?? folder.named);
    const files = () => this.gate.object(this.transport(server).files());
    // A Windows host starts it as the window's first pane; any other types it into the window's shell (#371).
    const program = workerStartsAsProgram(profile) ? await programFor(launch, session.cwd, files, (spec) => this.transport(server).run(spec)) : null;
    const created = await this.createWindow(session, server, name, program);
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
        const pane = await driver.resolvePane(created.server, ref, 1);
        const shell = await driver.paneCommandByHandle(created.server, pane).catch(() => null);
        const line = `${await changeDirectoryLine(files, dialect, session.cwd)} && ${renderLaunchLine(launch, dialect, shell)}`;
        await driver.sendKeysToHandle(created.server, pane, [line, 'Enter']);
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

  /**
   * The person has answered for this folder (a conversation is opened in no other), but in the hub: the interactive CLI
   * reads its own file and would ask again. Where that cannot be written, it asks in the window.
   */
  private async acceptFolder(terminal: HarnessTerminal, server: ServerConfig, folder: string, configDir: string | null): Promise<void> {
    const failed = (reason: string): void => this.deps.warn(`[sessions] ${server.name}: the CLI may ask again whether the folder is trusted: ${reason}`);
    try {
      const result = await this.deps.trustFolder(terminal, server, folder, configDir);
      if (result.action === 'failed') failed(result.reason);
    } catch (err) {
      failed(err instanceof Error ? err.message : String(err));
    }
  }

  private async createWindow(session: Session, server: ServerConfig, name: string, program: PaneProgram | null) {
    const lock = { serverIsolationMutex: this.deps.serverIsolationMutex, serverRepo: this.deps.serverRepo };
    // Also the window's own shell, and what is typed into it later, of a step's conversation.
    const keys = (fresh: ServerConfig): Record<string, string> => ({ ...this.deps.uiTokenEnv(fresh), ...(session.forStep && ISOLATION_MASKED_ENV) });
    let asked = false;
    try {
      return await createPlainWindow(keys, lock, server, async (fresh, env) => {
        const driver = this.driver(fresh);
        const options = { extraEnv: env, exactName: true, ...(program ? { program } : {}) };
        // A server may have two muxes, each with its own workspace of this name: the new window goes to the default one.
        const exists = (await driver.listWorkspacesStrict(fresh))
          .some((workspace) => workspace.name === chatWorkspaceName && (workspace.kind ?? fresh.defaultMux) === fresh.defaultMux);
        asked = true;
        return exists
          ? driver.openWindow(fresh, chatWorkspaceName, name, options).then(toCreated)
          : driver.openWorkspace(fresh, chatWorkspaceName, { ...options, windowName: name }).then(toCreated);
      });
    } catch (err) {
      // A program runs as soon as the mux has the request: an answer that does not come does not say it was not started.
      // (A shell window left this way has nothing of the conversation in it: the line is typed later.)
      if (err instanceof HubStoppingError || !program || !asked) throw err;
      if (await this.mayBeThere(server, name)) throw new WindowLeftError(err);
      throw err;
    }
  }

  /** False only when the mux answers that it has no window of this name. */
  private async mayBeThere(server: ServerConfig, name: string): Promise<boolean> {
    try {
      return await this.findNamed(server, name) !== null;
    } catch (err) {
      if (err instanceof HubStoppingError) throw err;
      this.deps.warn(`[sessions] the CLI window ${name} could not be looked for: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    }
  }

  private async findNamed(server: ServerConfig, name: string) {
    // In whichever mux it was made: the default may have been changed since.
    const [found] = (await this.driver(server).listWorkspacesStrict(server))
      .filter((workspace) => workspace.name === chatWorkspaceName)
      .flatMap((workspace) => workspace.windows.filter((window) => window.name === name).map((window) => ({ window, kind: workspace.kind ?? 'tmux' })));
    return found ?? null;
  }

  async locate(session: Session, server: ServerConfig, name: string): Promise<number | null> {
    const found = await this.findNamed(server, name);
    if (!found) return null;
    const ref = found.window.ref ?? { kind: found.kind, workspace: chatWorkspaceName, window: found.window.name };
    const windowId = this.addRow(session, server, ref);
    this.deps.windowsChanged(server.name);
    return windowId;
  }

  async mayStillBeOpen(server: ServerConfig, windowId: number | null, name: string | null): Promise<boolean> {
    const row = windowId === null ? null : this.deps.windowRepo.findById(windowId);
    if (row && await this.driver(server).windowExists(server, refOf(row))) return true;
    return name !== null && await this.findNamed(server, name) !== null;
  }

  async exists(server: ServerConfig, windowId: number): Promise<boolean> {
    const window = this.deps.windowRepo.findById(windowId);
    return window !== undefined && window !== null && !window.sleeping && this.driver(server).windowExists(server, refOf(window));
  }

  async find(server: ServerConfig, windowId: number, harness: string, conversationIds: readonly string[]): Promise<TerminalWindow | null> {
    const panes = await this.panesOf(server, windowId);
    if (!panes) return null;
    const processes = await this.transport(server).listProcesses();
    const pids = panes.map((pane) => pane.pid);
    return { windowId, ...windowProcesses(this.platform(server), processes, pids, new Set(conversationIds), conversationHarness(harness).processes) };
  }

  async inspect(server: ServerConfig, windowId: number): Promise<WindowInspection | null> {
    const panes = await this.panesOf(server, windowId);
    if (!panes) return null;
    const processes = await this.transport(server).listProcesses();
    const listed = new Set(processes.map((p) => p.pid));
    const pids = panes.map((pane) => {
      if (pane.pid === null || !listed.has(pane.pid)) throw new Error(`A pane of window ${windowId} cannot be looked into`);
      return pane.pid;
    });
    const found = claudesInWindow(this.platform(server), processes, pids);
    const driver = this.driver(server);
    const claudes = await Promise.all(found.claudes.map(async ({ panePid, ...claude }) => {
      const { handle } = panes.find((pane) => pane.pid === panePid)!;
      const screen = await driver.captureScreen(server, handle);
      return { ...claude, pane: handle, screen: screen.code === 0 ? screen.stdout : null };
    }));
    return { panes: panes.map((pane) => pane.handle), claudes, otherClaude: found.otherClaude };
  }

  /** The panes that still run something, with the process each was started with; null when the window is gone. */
  private async panesOf(server: ServerConfig, windowId: number): Promise<{ handle: PaneHandle; pid: number | null }[] | null> {
    const window = this.deps.windowRepo.findById(windowId);
    if (!window) return null;
    const driver = this.driver(server);
    const ref = refOf(window);
    if (!(await driver.windowExists(server, ref))) return null;
    const panes: { handle: PaneHandle; pid: number | null }[] = [];
    for (const pane of await driver.listPanesByRef(server, ref)) {
      // A pane whose process has ended holds nothing: misao keeps it in the window (on Windows it ends with the CLI).
      const { alive, verified } = await driver.probePane(server, pane.handle);
      if (!alive && verified) continue;
      panes.push({ handle: pane.handle, pid: await driver.panePidByHandle(server, pane.handle) });
    }
    return panes;
  }

  private platform(server: ServerConfig): NodeJS.Platform {
    return this.deps.transportFactory.hostProfileFor(server)?.platform ?? 'linux';
  }

  async end(server: ServerConfig, harness: string, processes: readonly ProcessId[], conversationIds: readonly string[]): Promise<void> {
    if (server.type === 'agent') {
      const { status, body } = await this.deps.transportFactory.getAgentTransport(server)
        .runnerCall('end-claudes', { harness, conversationIds: [...conversationIds], processes: [...processes] });
      if (status !== 200) throw new Error((body as { error?: string }).error ?? `The CLI in the window could not be ended (${status})`);
      return;
    }
    if (server.type !== 'local') throw new Error(`Processes on ${server.name} cannot be ended from here`);
    const transport = this.transport(server);
    await endProcesses(() => transport.listProcesses(), processes);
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
      windowType: 'agent', workerType: terminalOf(session.harness).workerType, workerModel: session.model, agentSessionId: session.harnessSessionId,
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

const refOf = (window: Window) => window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);

function toCreated(created: Awaited<ReturnType<IMuxClient['openWindow']>>) {
  return { result: created.result, windowName: created.windowName ?? created.ref.window, ref: created.ref };
}
