import type { IWindowRepository, Window } from '../windows/Window';
import type { ITaskRepository } from '../tasks/Task';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { Session } from '../sessions/Session';
import { SessionError } from '../sessions/Session';
import type { StartLocation, StartLocationPolicy } from '../sessions/StartLocationPolicy';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import { explicitConfigDirForSession } from '../transcripts/windowConfigDir';
import { locateWindowFolder, windowProjectId } from '../windows/windowFolder';
import type { InputCatalogTarget, InputSurface } from '../agents/InputCatalog';

export interface SessionLookup {
  find(id: number): Session | null;
  isTrusted(projectId: number, serverName: string, realPath: string): boolean;
}

export interface InputCandidateTargetResolverDeps {
  windowRepo: Pick<IWindowRepository, 'findById'>;
  taskRepo: Pick<ITaskRepository, 'findById'>;
  projectServerRepo: Pick<IProjectServerRepository, 'find'>;
  sessions: SessionLookup;
  locations: Pick<StartLocationPolicy, 'resolve'>;
  /** The agent seen in a window with no recorded worker type (started by hand); the screen names the agent the same way. */
  detectWindowHarness(win: Window): Promise<string | null>;
}

export type InputCandidateTargetResolution =
  | { available: true; harness: string; target: InputCatalogTarget }
  | { available: false; harness: string | null; reason: string };

function folderFailureReason(err: unknown): string {
  if (err instanceof SessionError) return err.code;
  if (err instanceof AgentUnreachableError) return 'unreachable';
  if (err instanceof GitNotFoundError) return 'git_not_found';
  return 'folder_check_failed';
}

/** Turns a conversation or a window into the server, folder and config folder the harness is asked from. */
export class InputCandidateTargetResolver {
  constructor(private readonly deps: InputCandidateTargetResolverDeps) {}

  async resolveSession(sessionId: number): Promise<InputCandidateTargetResolution> {
    const session = this.deps.sessions.find(sessionId);
    if (!session) throw new SessionError(404, 'session_not_found', `Session not found: ${sessionId}`);
    const locate = () => this.deps.locations.resolve(session.projectId, session.serverName, session.cwd);
    return this.resolveFolder(session.harness, session.projectId, locate, session.configDir, 'chat');
  }

  async resolveWindow(windowId: number): Promise<InputCandidateTargetResolution> {
    const win = this.deps.windowRepo.findById(windowId);
    if (!win) throw new SessionError(404, 'window_not_found', `Window not found: ${windowId}`);
    const harness = win.workerType ?? await this.deps.detectWindowHarness(win);
    if (harness === null) return { available: false, harness: null, reason: 'unsupported_harness' };
    const projectId = windowProjectId(this.deps, win);
    if (projectId === null) return { available: false, harness, reason: 'trust_required' };
    // Only a config folder the user named: naming the default folder changes the files Claude Code reads.
    const configDir = explicitConfigDirForSession(win, win.agentSessionId);
    return this.resolveFolder(harness, projectId, () => locateWindowFolder(this.deps, win, projectId), configDir, 'window');
  }

  private async resolveFolder(
    harness: string,
    projectId: number,
    locate: () => Promise<StartLocation>,
    configDir: string | null,
    surface: InputSurface,
  ): Promise<InputCandidateTargetResolution> {
    let location: StartLocation;
    try {
      location = await locate();
    } catch (err) {
      const reason = folderFailureReason(err);
      // Only the reason: the error's own words can carry host paths.
      console.warn(`[input-candidates] folder check failed: ${reason}`);
      return { available: false, harness, reason };
    }
    if (!this.deps.sessions.isTrusted(projectId, location.server.name, location.root)) {
      return { available: false, harness, reason: 'trust_required' };
    }
    return { available: true, harness, target: { server: location.server, cwd: location.cwd, configDir, surface } };
  }
}
