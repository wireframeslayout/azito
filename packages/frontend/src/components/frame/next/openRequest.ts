import type { ListKind } from '../../actions/listModel';
import type { IssueTarget } from '../../threads/newThreadDraft';
import { matchPath } from 'react-router-dom';
import { paths, projectIdOfPath } from '../../../paths';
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

export interface ThreadRequest {
  threadId: number;
  /** Not set: the conversation the thread's tab already had, or the thread's own first one. */
  sessionId?: number;
  /** A run of the thread to be brought to the front of it. */
  showRun?: number;
  /** What waits in the thread, of one kind, to be brought to the front of it. */
  showActions?: ListKind;
  title?: string | null;
  /** The keyboard goes to the tab: what asked for it is gone. */
  focus?: boolean;
}

/** A tab asked for by kind: read as a saved one is, before it is opened. */
export interface TabRequest {
  kind: string;
  data: unknown;
  /** The keyboard goes to the tab: what asked for it is gone. */
  focus?: boolean;
}

export interface NewThreadRequest {
  /** The project it is asked for from. */
  projectId?: number;
  /** The folder it is asked for from: a server of that project, and a folder there. */
  serverName?: string;
  cwd?: string;
  /** The issue the thread is about. A request without one takes away the one the draft had. */
  issueReference?: IssueTarget;
}

interface LocationState {
  openNewThread?: NewThreadRequest;
  openTab?: TabRequest;
  openThread?: ThreadRequest;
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

const positiveId = (value: string | null): number | undefined => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
};

/** The tab the location asks to open, if it asks for one by kind. Only the new screen has it. */
export function tabRequestFromLocation(state: unknown): TabRequest | null {
  return (state as LocationState | null)?.openTab ?? null;
}

/** The form for a new thread, if the location asks for it. Only the new screen has it. */
export function newThreadRequestFromLocation(state: unknown): NewThreadRequest | null {
  return (state as LocationState | null)?.openNewThread ?? null;
}

/** The thread the location asks to open. Only the new screen has tabs for threads. */
export function threadRequestFromLocation(search: string, state: unknown): ThreadRequest | null {
  const asked = state as LocationState | null;
  if (asked?.openThread) return asked.openThread;
  if (asked?.openChat || asked?.openTaskId) return null;
  const params = new URLSearchParams(search);
  const threadId = positiveId(params.get('thread'));
  return threadId === undefined ? null : { threadId, sessionId: positiveId(params.get('chat')) };
}

/** The project whose page the address names (`/projects/:id`). Only the new screen has a tab for it. */
export function projectPageFromLocation(pathname: string): number | null {
  return positiveId(matchPath('/projects/:id', pathname)?.params.id ?? null) ?? null;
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

/** The terminal the location asks for, if that is what it asks for first. */
export function terminalTargetFromLocation(search: string, state: unknown, projectId?: string): TerminalOpenTarget | null {
  const asked = state as LocationState | null;
  if (asked?.openChat || asked?.openTaskId || threadRequestFromLocation(search, state) || chatRequestFromLocation(search, state, projectId)) return null;
  const params = new URLSearchParams(search);
  const serverName = params.get('server');
  if (params.get('task') || !serverName) return null;
  const windowId = positiveId(params.get('windowId'));
  if (windowId !== undefined) return { serverName, windowId, target: '' };
  const target = params.get('target');
  return target ? { serverName, target } : null;
}

/** What the location asks to open, in the order the current screen reads it. */
export function requestFromLocation(search: string, state: unknown, projectId?: string): OpenRequest | null {
  const asked = state as LocationState | null;
  // Not for the current screen: it stays where it is, and a reload of the new one opens it.
  if (threadRequestFromLocation(search, state)) return null;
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

/** Whether the location still asks for something to be opened. */
export function asksToOpen(pathname: string, search: string, state: unknown): boolean {
  return tabRequestFromLocation(state) !== null || newThreadRequestFromLocation(state) !== null || projectPageFromLocation(pathname) !== null
    || threadRequestFromLocation(search, state) !== null || requestFromLocation(search, state, projectIdOfPath(pathname)) !== null;
}
