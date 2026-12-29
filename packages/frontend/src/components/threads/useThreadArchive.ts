import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatWindowId } from '@azito/shared';
import type { TFunction } from 'i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useToast } from '../../hooks/useToast';
import { conversationLines, type ActiveConversation } from '../../lib/taskMutationResult';
import { refusalOf, type SessionRefusal } from '../chat/sessionErrors';
import type { ThreadDetail } from './threadTypes';

export type ThreadArchiveOperation = 'archive' | 'unarchive';

export interface ThreadArchive {
  /** What is under way; null when nothing is. */
  busy: ThreadArchiveOperation | null;
  failure: SessionRefusal | null;
  /** No answer came back: whether it was done is read again. `checked`: it was read, and it was not done by then. */
  unknown: { threadId: number; operation: ThreadArchiveOperation; checked: boolean } | null;
  archive: (threadId: number) => Promise<void>;
  unarchive: (threadId: number) => Promise<void>;
  /** Closes the notice of a refusal or of a request without an answer. */
  dismiss: () => void;
}

type Translate = TFunction<['workspace', 'chat', 'tasks']>;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const refusalFor = ({ status, body }: { status: number; body: unknown }): SessionRefusal => refusalOf(body) ?? { error: `HTTP ${status}` };

function activeConversations(refusal: SessionRefusal): ActiveConversation[] | null {
  const { conversations } = refusal as SessionRefusal & { conversations?: ActiveConversation[] };
  return refusal.code === 'conversations_active' && conversations ? conversations : null;
}

/** Whether everything at work now was in what the person agreed to stop. */
function agreedTo(now: ActiveConversation[], agreed: ActiveConversation[]): boolean {
  return now.every(({ number, running }) => {
    const known = agreed.find((c) => c.number === number);
    return !!known && running.every((what) => known.running.includes(what));
  });
}

/** What archiving the thread takes with it, asked about before anything is stopped. */
function summaryOf(t: Translate, thread: ThreadDetail): string {
  const subthreads = thread.subthreads.filter((sub) => sub.archivedAt === null);
  const all = [thread, ...subthreads];
  const sum = (count: (of: ThreadDetail['subthreads'][number]) => number) => all.reduce((total, of) => total + count(of), 0);
  const own = thread.conversationList
    .filter((c) => c.archivedAt === null && c.activity !== 'idle')
    .map((c) => `${formatWindowId(c.number)}${c.title ? ` ${c.title}` : ''} — ${t(`chat:activity.${c.activity as Exclude<typeof c.activity, 'idle'>}`)}`);
  const below = subthreads.reduce((total, sub) => total + sub.conversations.working + sub.conversations.waiting, 0);
  const atWork = below > 0 ? [...own, t('thread.confirmArchive.inSubthreads', { count: below })] : own;
  return [
    t('thread.confirmArchive.message'),
    '',
    t('thread.confirmArchive.actions', { confirm: sum((of) => of.openActions.confirm), todo: sum((of) => of.openActions.todo) }),
    t('thread.confirmArchive.subthreads', { number: subthreads.length }),
    atWork.length === 0 ? t('thread.confirmArchive.idle') : `${t('thread.confirmArchive.atWork')}\n${atWork.join('\n')}`,
  ].join('\n');
}

/**
 * Archives and restores threads. Every step is asked of the thread given at the start, whatever is looked at meanwhile.
 * `onChanged`: something of that thread may be different now.
 */
export function useThreadArchive(onChanged: () => void): ThreadArchive {
  const { t } = useTranslation(['workspace', 'chat', 'tasks']);
  const confirm = useConfirm();
  const { showToast } = useToast();
  const running = useRef(false);
  const [busy, setBusy] = useState<ThreadArchiveOperation | null>(null);
  const [failure, setFailure] = useState<ThreadArchive['failure']>(null);
  const [unknown, setUnknown] = useState<ThreadArchive['unknown']>(null);

  const read = async (threadId: number): Promise<ThreadDetail> => {
    const answer = await callApiWithStatus('GET /api/threads/:id', { params: { id: String(threadId) } });
    if (answer.status !== 200) throw refusalFor(answer);
    return answer.body as ThreadDetail;
  };

  const done = (operation: ThreadArchiveOperation) => showToast(t(operation === 'archive' ? 'thread.archivedDone' : 'thread.restoredDone'));

  /** Reads what became of a request that was not answered. */
  const check = async ({ threadId, operation }: NonNullable<ThreadArchive['unknown']>) => {
    let thread: ThreadDetail;
    try {
      thread = await read(threadId);
    } catch {
      // Still out of reach: asked again at the next connection.
      return;
    }
    if ((thread.archivedAt !== null) === (operation === 'archive')) {
      setUnknown(null);
      done(operation);
    } else {
      setUnknown({ threadId, operation, checked: true });
    }
    onChanged();
  };

  /** Sends one of the two requests. Null: it was done. A request that got no answer is not taken to have failed. */
  const send = async (threadId: number, operation: ThreadArchiveOperation, endConversations: boolean): Promise<SessionRefusal | 'unanswered' | null> => {
    const params = { id: String(threadId) };
    try {
      const answer = operation === 'archive'
        ? await callApiWithStatus('POST /api/threads/:id/archive', { params, body: endConversations ? { endConversations } : {} })
        : await callApiWithStatus('POST /api/threads/:id/unarchive', { params });
      return answer.status === 200 ? null : refusalFor(answer);
    } catch {
      const pending = { threadId, operation, checked: false };
      setUnknown(pending);
      void check(pending);
      return 'unanswered';
    }
  };

  /**
   * The hub refuses while conversations are at work and changes nothing, so it is asked once more after the person agreed:
   * the conversations are only stopped when every one of them was shown.
   */
  const stopAndArchive = async (threadId: number): Promise<SessionRefusal | 'unanswered' | 'declined' | null> => {
    let agreed: ActiveConversation[] | null = null;
    for (;;) {
      const refused = await send(threadId, 'archive', false);
      const atWork = refused && refused !== 'unanswered' ? activeConversations(refused) : null;
      if (!atWork) return refused;
      if (agreed && agreedTo(atWork, agreed)) return send(threadId, 'archive', true);
      const ok = await confirm({
        title: t('tasks:actions.stopConversations'),
        message: t('thread.confirmArchive.stop', { list: conversationLines(atWork, t as unknown as (key: string) => string) }),
        confirmLabel: t('tasks:actions.stopAndArchive'),
        danger: true,
      });
      if (!ok) return 'declined';
      agreed = atWork;
    }
  };

  const run = async (operation: ThreadArchiveOperation, work: () => Promise<SessionRefusal | 'unanswered' | 'declined' | null>) => {
    if (running.current) return;
    running.current = true;
    setFailure(null);
    setUnknown(null);
    try {
      const outcome = await work();
      if (outcome === null) done(operation);
      else if (outcome !== 'unanswered' && outcome !== 'declined') setFailure(outcome);
      // Also after a refusal: some of the conversations may have been stopped.
      if (outcome !== 'declined') onChanged();
    } catch (err) {
      setFailure(refusalOf(err) ?? { error: messageOf(err) });
    }
    running.current = false;
    setBusy(null);
  };

  const archive = (threadId: number) => run('archive', async () => {
    const thread = await read(threadId);
    // Archived elsewhere meanwhile: what was wanted is so.
    if (thread.archivedAt !== null) return null;
    const ok = await confirm({ title: t('thread.archive'), message: summaryOf(t, thread), confirmLabel: t('thread.archive') });
    if (!ok) return 'declined';
    setBusy('archive');
    return stopAndArchive(threadId);
  });

  const unarchive = (threadId: number) => run('unarchive', () => {
    setBusy('unarchive');
    return send(threadId, 'unarchive', false);
  });

  useNotificationChannel({
    onConnected: () => { if (unknown) void check(unknown); },
    onThreadUpdated: (id) => { if (unknown?.threadId === id) void check(unknown); },
  });

  const dismiss = () => {
    setFailure(null);
    setUnknown(null);
  };

  return { busy, failure, unknown, archive, unarchive, dismiss };
}
