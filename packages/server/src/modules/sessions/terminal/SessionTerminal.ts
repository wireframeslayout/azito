import { muxRefFromTmuxTarget } from '@azito/shared';
import { chatWindowName, chatWorkspaceName } from '../../../shared/resourceNames';
import { changeDirectoryLine } from '../../../shared/os/changeDirectoryLine';
import { shellDialectFor } from '../../../shared/os/shellDialect';
import { isBareShellCommand } from '../../../shared/os/shellCommands';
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

  async open(session: Session, server: ServerConfig, resume: boolean, opened: (windowId: number) => void): Promise<void> {
    const launch = buildCliLaunch(session, resume, this.deps.claudeCommand);
    const profile = this.deps.transportFactory.hostProfileFor(server);
    const files = () => this.deps.transportFactory.getTransport(server).files();
    // A Windows host starts it as the window's first pane; any other types it into the window's shell (#371).
    const program = workerStartsAsProgram(profile) ? await programFor(launch, session.cwd, files) : null;
    const lock = { serverIsolationMutex: this.deps.serverIsolationMutex, serverRepo: this.deps.serverRepo };
    const created = await createPlainWindow(this.deps.uiTokenEnv, lock, server, async (fresh, env) => {
      const driver = this.driver(fresh);
      const name = chatWindowName(session.id);
      const options = { extraEnv: env, ...(program ? { program } : {}) };
      const exists = (await driver.listWorkspacesStrict(fresh)).some((workspace) => workspace.name === chatWorkspaceName);
      return exists
        ? driver.openWindow(fresh, chatWorkspaceName, name, options).then(toCreated)
        : driver.openWorkspace(fresh, chatWorkspaceName, { ...options, windowName: name }).then(toCreated);
    });
    const driver = this.driver(created.server);
    const ref = created.ref!;
    let windowId: number | null = null;
    try {
      windowId = this.deps.windowRepo.add({
        ownerType: 'project', projectId: session.projectId, taskId: null, serverName: server.name,
        tmuxTarget: muxWindowTarget(ref), muxRef: ref, label: session.title ?? `chat ${session.id}`, isPrimary: false,
        windowType: 'agent', workerType: 'claude', workerModel: session.model, agentSessionId: session.harnessSessionId,
        launchCommand: null, workingDirectory: session.cwd, paneLayout: null, sleeping: false,
      });
      // Named after the chat, as a name a person gave: the title a shell or the CLI puts on the pane does not replace it.
      this.deps.windowRepo.update(windowId, { labelSource: 'user' });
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

  async find(server: ServerConfig, windowId: number): Promise<TerminalWindow | null> {
    const window = this.deps.windowRepo.findById(windowId);
    if (!window) return null;
    const driver = this.driver(server);
    const ref = refOf(window);
    if (!(await driver.windowExists(server, ref))) return null;
    const panes = await driver.listPanesByRef(server, ref);
    const occupied = panes.length > 1 || panes.some((pane) => pane.commandKnown === false || !isBareShellCommand(pane.command));
    return { windowId, occupied };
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

  private driver(server: ServerConfig): IMuxClient {
    return this.deps.muxDriverRegistry.resolve(server);
  }
}

const refOf = (window: Window) => window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);

function toCreated(created: Awaited<ReturnType<IMuxClient['openWindow']>>) {
  return { result: created.result, windowName: created.windowName ?? created.ref.window, ref: created.ref };
}
