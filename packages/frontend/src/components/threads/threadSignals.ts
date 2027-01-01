import type { AgentActivityInfo } from '../../hooks/useAgentActivity';
import { isWorking } from '../../lib/chatActivity';
import type { FinishedEntry } from '../../lib/finishedWindows';
import { markOf } from '../chat/SessionMark';
import type { ChatSession } from '../chat/sessionTypes';
import type { ThreadNode } from './threadList';

/** Everything that concerns the person about a row; one of them is shown (`pickMark`). */
export interface ThreadSignals {
  stopped: boolean;
  /** How many things wait for the person. */
  mine: number;
  working: boolean;
  fresh: boolean;
  /** A person stopped the thread's own run. Said of that row alone: there is nothing to attend to. */
  halted: boolean;
  /** The thread's own run finished with its batch taking nothing in. Said of that row alone, as `halted`. */
  empty: boolean;
  /** The batch of its parent is done with the thread: taken in or gone on without. Said of that row alone. */
  batchDone: boolean;
}

type ThreadMarkKind = 'stopped' | 'mine' | 'working' | 'fresh' | 'halted' | 'nothingMerged' | 'batchDone';

/** The activity of windows and the endings not seen yet, looked up by what a thread has. */
interface MarkSources {
  windowsByTask: Map<number, AgentActivityInfo[]>;
  windowById: Map<number, AgentActivityInfo>;
  freshSessions: Set<number>;
  freshTasks: Set<number>;
  freshWindows: Set<number>;
}

export function markSources(entries: ReadonlyMap<string, AgentActivityInfo>, finished: readonly FinishedEntry[]): MarkSources {
  const sources: MarkSources = {
    windowsByTask: new Map(), windowById: new Map(), freshSessions: new Set(), freshTasks: new Set(), freshWindows: new Set(),
  };
  for (const entry of entries.values()) {
    if (!entry.running) continue;
    if (entry.windowId !== undefined) sources.windowById.set(entry.windowId, entry);
    if (entry.taskId === undefined) continue;
    const list = sources.windowsByTask.get(entry.taskId);
    if (list) list.push(entry);
    else sources.windowsByTask.set(entry.taskId, [entry]);
  }
  for (const entry of finished) {
    if (entry.seenAt != null) continue;
    if (entry.sessionId != null) {
      sources.freshSessions.add(entry.sessionId);
      continue;
    }
    if (entry.taskId != null) sources.freshTasks.add(entry.taskId);
    if (entry.windowId != null) sources.freshWindows.add(entry.windowId);
  }
  return sources;
}

/** The window a conversation is open in, while the CLI has it. */
const cliWindowOf = (chat: ChatSession): number | null => (chat.owner === 'cli' ? chat.windowId : null);

export function chatSignals(chat: ChatSession, sources: MarkSources): ThreadSignals {
  const mark = markOf(chat);
  const windowId = cliWindowOf(chat);
  // In the CLI the conversation moves in its window, which is what says so.
  const window = windowId === null ? undefined : sources.windowById.get(windowId);
  const waiting = mark === 'waiting' || mark === 'needs_resolution' || window?.status === 'blocked';
  return {
    stopped: mark === 'error' || mark === 'unreachable',
    mine: waiting ? 1 : 0,
    working: isWorking(mark) || window?.status === 'working',
    fresh: sources.freshSessions.has(chat.id) || (windowId !== null && sources.freshWindows.has(windowId)),
    halted: false,
    empty: false,
    batchDone: false,
  };
}

function addSignals(a: ThreadSignals, b: ThreadSignals): ThreadSignals {
  return { stopped: a.stopped || b.stopped, mine: a.mine + b.mine, working: a.working || b.working, fresh: a.fresh || b.fresh, halted: a.halted, empty: a.empty, batchDone: a.batchDone };
}

/** A thread with its conversations, without its subthreads. */
export function ownSignals({ thread, chats }: ThreadNode, sources: MarkSources): ThreadSignals {
  const run = thread.run?.status;
  const halted = thread.run?.stoppedByPerson ?? false;
  const inChats = new Set(chats.map(cliWindowOf));
  const windows = (sources.windowsByTask.get(thread.id) ?? []).filter((w) => w.windowId === undefined || !inChats.has(w.windowId));
  // A run that waits and its window that waits are the same question: counted once.
  const runWaits = run === 'waiting_input' || run === 'phase_review' || run === 'pending_approval'
    || windows.some((w) => w.status === 'blocked');
  // While a batch holds the thread, what the batch says of it stands: a failed run of it is the batch's to ask about.
  const held = thread.batch?.held === true ? thread.batch.state : null;
  const settled = thread.batch?.state === 'done' || thread.batch?.state === 'skipped';
  return chats.map((chat) => chatSignals(chat, sources)).reduce(addSignals, {
    // An automation the hub turned off by itself does nothing more until a person looks.
    stopped: (held === null && run === 'failed' && !halted) || !!thread.automation?.pausedReason,
    mine: thread.openActions.confirm + thread.openActions.todo + (runWaits ? 1 : 0) + (held === 'confirm' ? 1 : 0)
      + (thread.automation?.waitingApproval ?? 0),
    working: held === 'running' || run === 'running' || run === 'in_progress' || windows.some((w) => w.status === 'working'),
    fresh: sources.freshTasks.has(thread.id),
    halted: held === null && halted,
    empty: held === null && (thread.run?.nothingMerged ?? false),
    batchDone: settled,
  });
}

export function totalSignals(node: ThreadNode, sources: MarkSources): ThreadSignals {
  return node.children.map((child) => totalSignals(child, sources)).reduce(addSignals, ownSignals(node, sources));
}

/** What a row says: its own, and that of the subthreads that have no row of their own (closed, or not drawn yet). */
export function rowSignals(node: ThreadNode, sources: MarkSources, isDrawn: (threadId: number) => boolean): ThreadSignals {
  const undrawn = node.children.filter((child) => !isDrawn(child.thread.id));
  return undrawn.map((child) => totalSignals(child, sources)).reduce(addSignals, ownSignals(node, sources));
}

/** What waits among the threads that have no row: said on "more". */
export function undrawnWaiting(nodes: ThreadNode[], sources: MarkSources, isDrawn: (threadId: number) => boolean): ThreadSignals {
  const undrawn = nodes.filter((node) => !isDrawn(node.thread.id));
  const mine = undrawn.reduce((sum, node) => sum + rowSignals(node, sources, isDrawn).mine, 0);
  return { stopped: false, mine, working: false, fresh: false, halted: false, empty: false, batchDone: false };
}

/** What waits and what is new in all the threads, said where none of them is drawn. */
export function waitingInAll(nodes: ThreadNode[], sources: MarkSources): ThreadSignals {
  const all = nodes.map((node) => totalSignals(node, sources));
  return { stopped: false, mine: all.reduce((sum, s) => sum + s.mine, 0), working: false, fresh: all.some((s) => s.fresh), halted: false, empty: false, batchDone: false };
}

export function pickMark({ stopped, mine, working, fresh, halted, empty, batchDone }: ThreadSignals): ThreadMarkKind | null {
  if (stopped) return 'stopped';
  if (mine > 0) return 'mine';
  if (working) return 'working';
  if (fresh) return 'fresh';
  if (halted) return 'halted';
  if (empty) return 'nothingMerged';
  return batchDone ? 'batchDone' : null;
}

/** A row that is shown however far down it is. One that only stopped is not: old failures would fill the list. */
export const mustShow = ({ mine, working, fresh }: ThreadSignals): boolean => mine > 0 || working || fresh;
