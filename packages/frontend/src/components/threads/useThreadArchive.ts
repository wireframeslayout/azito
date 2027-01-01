import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteResponse, WorkflowRunProgress } from '@azito/contract';
import { formatWindowId } from '@azito/shared';
import type { TFunction } from 'i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useChatSessions } from '../../hooks/useChatSessions';
import { useConfirm } from '../../hooks/useConfirm';
import { useConfirmWithAutomations } from '../../hooks/useConfirmWithAutomations';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useToast } from '../../hooks/useToast';
import { conversationLines, type ActiveConversation } from '../../lib/taskMutationResult';
import { refusalOf, type SessionRefusal } from '../chat/sessionErrors';
import type { ChatSession } from '../chat/sessionTypes';
import type { ThreadDetail } from './threadTypes';

export type ThreadArchiveOperation = 'archive' | 'unarchive';

/** How long the thread is read for before the operation gives up. */
export const READ_TIMEOUT_MS = 10_000;
/**
 * What the hub is given for each thing it stops before an answer is taken to be lost. Stopping one conversation may take it
 * a grace of 10 s and twice 15 s for its runner, and more where a terminal has it.
 */
export const STOP_TIMEOUT_MS = 60_000;

/** Rejects with `late` when `work` has not settled in time; what it was doing is not called off. */
function within<T>(ms: number, work: Promise<T>, late: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(late)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Subthreads are archived one after another, and each conversation and run takes its time. */
function archiveTimeout(thread: ThreadDetail): number {
  const open = thread.conversationList.filter((c) => c.archivedAt === null).length
    + thread.subthreads.reduce((total, sub) => total + sub.conversations.open, 0);
  return STOP_TIMEOUT_MS * (1 + thread.subthreads.length + thread.doneFireSubthreads + open);
}

/** Anything of the thread or its subthreads that is still to be stopped. */
function hasOpenConversations(thread: ThreadDetail): boolean {
  return thread.conversationList.some((c) => c.archivedAt === null) || thread.subthreads.some((sub) => sub.conversations.open > 0);
}

const nameOf = (thread: ThreadDetail): string => `#${thread.id} ${thread.title}`;

export type KeptThreadWorktree = NonNullable<RouteResponse<'POST /api/threads/:id/archive'>['keptWorktrees']>[number];

export interface ThreadArchive {
  /** What is under way, from the press on; null when nothing is. */
  busy: ThreadArchiveOperation | 'reading' | null;
  failure: SessionRefusal | null;
  /** No answer came back: whether it was done is read again. `checked`: it was read, and it was not done by then. */
  unknown: { threadId: number; operation: ThreadArchiveOperation; checked: boolean } | null;
  /** The worktrees of workflow runs the last archiving left where they are. */
  kept: KeptThreadWorktree[];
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

/** A workflow run that archiving would stop. */
type RunAtWork = { threadId: number; run: WorkflowRunProgress };

/** What archiving the thread takes with it, asked about before anything is stopped. */
function summaryOf(t: Translate, thread: ThreadDetail, chats: readonly ChatSession[], runs: readonly RunAtWork[]): string {
  const subthreads = thread.subthreads.filter((sub) => sub.archivedAt === null);
  const all = [thread, ...subthreads];
  const sum = (count: (of: ThreadDetail['subthreads'][number]) => number) => all.reduce((total, of) => total + count(of), 0);
  // A terminal's conversation is at work for this purpose, whatever it says it does: archiving ends Claude Code there.
  const terminal = chats.filter((c) => c.owner === 'cli' && all.some((of) => of.id === c.taskId));
  const inTerminal = t('tasks:actions.running.in_terminal');
  const line = (c: { number: number; title: string | null }, what: (string | false)[]) =>
    `${formatWindowId(c.number)}${c.title ? ` ${c.title}` : ''} — ${what.filter(Boolean).join(' / ')}`;
  const own = thread.conversationList.flatMap((c) => {
    const held = terminal.some((chat) => chat.id === c.id);
    if (c.archivedAt !== null || (c.activity === 'idle' && !held)) return [];
    return [line(c, [c.activity !== 'idle' && t(`chat:activity.${c.activity}`), held && inTerminal])];
  });
  const heldBelow = terminal.filter((c) => c.taskId !== thread.id).map((c) => line(c, [inTerminal]));
  const below = subthreads.reduce((total, sub) => total + sub.conversations.working + sub.conversations.waiting, 0);
  // A step's conversation is not among the thread's: it is told by its run.
  const ofSteps = runs.flatMap(({ run }) => run.steps.flatMap((step) => step.partners.flatMap((partner) => (
    partner.state === 'running' && partner.sessionNumber !== null
      ? [`${formatWindowId(partner.sessionNumber)} — ${t('thread.confirmArchive.step', { step: step.label })}`]
      : []
  ))));
  const atWork = [...own, ...ofSteps, ...heldBelow, ...(below > 0 ? [t('thread.confirmArchive.inSubthreads', { count: below })] : [])];
  const workflows = runs.map(({ threadId, run }) => `#${threadId} ${run.workflowLabel ?? ''} (${t('workflow.run.label', { number: run.number })})`);
  return [
    nameOf(thread),
    '',
    t('thread.confirmArchive.message'),
    '',
    t('thread.confirmArchive.actions', { confirm: sum((of) => of.openActions.confirm), todo: sum((of) => of.openActions.todo) }),
    t('thread.confirmArchive.subthreads', { number: subthreads.length + thread.doneFireSubthreads }),
    ...(workflows.length > 0 ? [`${t('thread.confirmArchive.workflows')}\n${workflows.join('\n')}`] : []),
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
  const confirmWithAutomations = useConfirmWithAutomations();
  const chats = useChatSessions();
  const { showToast } = useToast();
  const running = useRef(false);
  const [busy, setBusy] = useState<ThreadArchive['busy']>(null);
  const [failure, setFailure] = useState<ThreadArchive['failure']>(null);
  const [unknown, setUnknown] = useState<ThreadArchive['unknown']>(null);
  const [kept, setKept] = useState<KeptThreadWorktree[]>([]);

  const read = async (threadId: number): Promise<ThreadDetail> => {
    const request = callApiWithStatus('GET /api/threads/:id', { params: { id: String(threadId) } });
    const answer = await within(READ_TIMEOUT_MS, request, t('thread.readTimedOut'));
    if (answer.status !== 200) throw refusalFor(answer);
    return answer.body as ThreadDetail;
  };

  /** Throws where it cannot be told: nothing is said to be at rest without having been read. */
  const runsAtWork = async (thread: ThreadDetail): Promise<RunAtWork[]> => {
    const ran = [thread, ...thread.subthreads.filter((sub) => sub.archivedAt === null)]
      .flatMap(({ id, run }) => (run?.engine === 'steps' ? [{ threadId: id, runId: run.id }] : []));
    const found = await Promise.all(ran.map(async ({ threadId, runId }) => {
      const request = callApiWithStatus('GET /api/threads/:id/workflow-runs/:runId', { params: { id: String(threadId), runId: String(runId) } });
      const answer = await within(READ_TIMEOUT_MS, request, t('thread.readTimedOut'));
      if (answer.status !== 200) throw refusalFor(answer);
      return { threadId, run: answer.body as WorkflowRunProgress };
    }));
    return found.filter(({ run }) => run.active || run.unstopped || run.stopping);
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
      // The run marks a thread archived before every conversation is stopped: the mark alone does not say it was finished.
      if (operation === 'archive' && hasOpenConversations(thread)) setFailure({ code: 'conversations_left', error: t('thread.answerLost') });
      else done(operation);
    } else {
      setUnknown({ threadId, operation, checked: true });
    }
    onChanged();
  };

  /** Sends one of the two requests. Null: it was done. A request that got no answer is not taken to have failed. */
  const send = async (
    threadId: number, operation: ThreadArchiveOperation, endConversations: boolean, timeout: number,
  ): Promise<SessionRefusal | 'unanswered' | null> => {
    const params = { id: String(threadId) };
    try {
      const request = operation === 'archive'
        ? callApiWithStatus('POST /api/threads/:id/archive', { params, body: endConversations ? { endConversations } : {} })
        : callApiWithStatus('POST /api/threads/:id/unarchive', { params });
      // Not called off when late: the hub may still be at it, and what became of it is read.
      const answer = await within(timeout, request, 'no answer');
      if (answer.status !== 200) return refusalFor(answer);
      if (operation === 'archive') setKept((answer.body as RouteResponse<'POST /api/threads/:id/archive'>).keptWorktrees ?? []);
      return null;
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
  const stopAndArchive = async (thread: ThreadDetail): Promise<SessionRefusal | 'unanswered' | 'declined' | null> => {
    let agreed: ActiveConversation[] | null = null;
    const timeout = archiveTimeout(thread);
    for (;;) {
      const refused = await send(thread.id, 'archive', false, timeout);
      const atWork = refused && refused !== 'unanswered' ? activeConversations(refused) : null;
      if (!atWork) return refused;
      if (agreed && agreedTo(atWork, agreed)) return send(thread.id, 'archive', true, timeout);
      const ok = await confirm({
        title: t('tasks:actions.stopConversations'),
        message: `${nameOf(thread)}\n\n${t('thread.confirmArchive.stop', { list: conversationLines(atWork, t as unknown as (key: string) => string) })}`,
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
    setKept([]);
    setBusy(operation === 'archive' ? 'reading' : operation);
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
    const runs = await runsAtWork(thread);
    const ok = await confirmWithAutomations(
      { title: t('thread.archive'), message: summaryOf(t, thread, chats, runs), confirmLabel: t('thread.archive') },
      { effect: 'off', threadId: thread.id },
    );
    if (!ok) return 'declined';
    setBusy('archive');
    return stopAndArchive(thread);
  });

  const unarchive = (threadId: number) => run('unarchive', () => send(threadId, 'unarchive', false, STOP_TIMEOUT_MS));

  useNotificationChannel({
    onConnected: () => { if (unknown) void check(unknown); },
    onThreadUpdated: (id) => { if (unknown?.threadId === id) void check(unknown); },
  });

  const dismiss = () => {
    setFailure(null);
    setUnknown(null);
    setKept([]);
  };

  return { busy, failure, unknown, kept, archive, unarchive, dismiss };
}
