import type { ChatSession } from '../../chat/sessionTypes';
import { chatSignals, type markSources } from '../threadSignals';
import type { ThreadDetail } from '../threadTypes';

export interface RunningItem {
  kind: 'conversation' | 'subthread' | 'run';
  id: number;
  title: string | null;
  /** The conversation's number. */
  number?: number;
  state: 'working' | 'waiting';
}

type RunStatus = NonNullable<ThreadDetail['run']>['status'];

function runState(status: RunStatus): RunningItem['state'] | null {
  if (status === 'running' || status === 'in_progress') return 'working';
  return status === 'waiting_input' || status === 'phase_review' || status === 'pending_approval' ? 'waiting' : null;
}

/** What of a thread is at work or waits for the person, the waiting first. */
export function runningItems(thread: ThreadDetail, chats: readonly ChatSession[], sources: ReturnType<typeof markSources>): RunningItem[] {
  if (thread.archivedAt !== null) return [];
  const items: RunningItem[] = [];
  for (const c of thread.conversationList.filter((entry) => entry.archivedAt === null)) {
    // One that is not listed yet says what the thread's read said.
    const chat = chats.find((entry) => entry.id === c.id);
    const signals = chat
      ? chatSignals(chat, sources)
      : { mine: c.activity === 'waiting' || c.activity === 'needs_resolution' ? 1 : 0, working: c.activity === 'running' || c.activity === 'background' };
    if (signals.mine > 0 || signals.working) {
      items.push({ kind: 'conversation', id: c.id, title: chat?.title ?? c.title, number: c.number, state: signals.mine > 0 ? 'waiting' : 'working' });
    }
  }
  for (const sub of thread.subthreads.filter((entry) => entry.archivedAt === null)) {
    const run = sub.run ? runState(sub.run.status) : null;
    const waiting = sub.conversations.waiting > 0 || run === 'waiting';
    if (waiting || sub.conversations.working > 0 || run === 'working') {
      items.push({ kind: 'subthread', id: sub.id, title: sub.title, state: waiting ? 'waiting' : 'working' });
    }
  }
  const run = thread.run ? runState(thread.run.status) : null;
  if (thread.run && run) items.push({ kind: 'run', id: thread.run.id, title: null, state: run });
  return items.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
}
