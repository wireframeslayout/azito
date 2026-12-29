import { paths } from '../../../paths';
import type { TerminalOpenTarget } from '../../../lib/terminalTargetOpen';
import type { FrameDestination } from '../FrameProvider';

/** Something the new screen was asked to open, kept in the form the current screen reads (`location.state` or the URL). */
export interface OpenRequest {
  projectId?: number | string;
  /** Lets the project be looked up when the request did not name one. */
  taskId?: number;
  search?: string;
  state?: unknown;
  /** Called when the person has said yes and the current screen has taken over. */
  onAccepted?: () => void;
}

interface ChatRequest {
  projectId: number;
  sessionId: number;
  title: string | null;
}

interface LocationState {
  openTaskId?: number;
  openTaskTitle?: string;
  from?: 'global' | 'workspace';
  openChat?: ChatRequest;
}

export function taskRequest(taskId: number, projectId?: number, onAccepted?: () => void): OpenRequest {
  return { projectId, taskId, state: { openTaskId: taskId }, onAccepted };
}

export function terminalRequest(req: TerminalOpenTarget, projectId?: string): OpenRequest {
  const params: Record<string, string> = req.windowId != null
    ? { windowId: String(req.windowId), server: req.serverName }
    : { server: req.serverName, target: req.target };
  return { projectId, search: `?${new URLSearchParams(params)}`, onAccepted: req.onAccepted };
}

/** The conversation the location asks to open, if that is what it asks for first. */
export function chatRequestFromLocation(search: string, state: unknown, projectId?: string): ChatRequest | null {
  const asked = state as LocationState | null;
  if (asked?.openChat) return asked.openChat;
  const params = new URLSearchParams(search);
  if (asked?.openTaskId || params.get('task')) return null;
  const sessionId = Number(params.get('chat'));
  if (!Number.isInteger(sessionId) || sessionId <= 0 || projectId === undefined) return null;
  return { projectId: Number(projectId), sessionId, title: null };
}

/** What the location asks to open, in the order the current screen reads it. */
export function requestFromLocation(search: string, state: unknown, projectId?: string): OpenRequest | null {
  const asked = state as LocationState | null;
  if (asked?.openChat) return { projectId: asked.openChat.projectId, state: { openChat: asked.openChat } };
  if (asked?.openTaskId) {
    const { openTaskId, openTaskTitle, from } = asked;
    return { projectId, taskId: openTaskId, state: { openTaskId, openTaskTitle, from } };
  }
  const params = new URLSearchParams(search);
  const task = params.get('task');
  if (task) return { projectId, taskId: Number(task), search };
  const isChat = Number(params.get('chat')) > 0 && projectId !== undefined;
  const isTerminal = !!params.get('server') && !!(params.get('windowId') || params.get('target'));
  return isChat || isTerminal ? { projectId, search } : null;
}

export function destinationFor(request: OpenRequest, projectId: number | string | null): FrameDestination {
  const path = projectId === null ? paths.root() : paths.workspace(projectId);
  return { to: `${path}${request.search ?? ''}`, state: request.state };
}
