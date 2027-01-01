import type { ThreadActivityEvent, ThreadArtifact, ThreadReference } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import { panelDomId } from '../../frame/next/tabs/domIds';
import { useOpenActions } from '../../frame/next/useOpenActions';
import { useOpenThread } from '../../frame/next/useOpenThread';
import type { IconName } from '../../ui/Icon';
import { isKnownKind, isWebUrl, referenceIcon, referenceName, type RowTarget } from '../references/referenceKinds';
import { useReferenceTargets } from '../references/useReferenceTargets';
import { openFrom } from './openFrom';
import type { ActivityHost } from './threadActivityContext';

export interface RowSpec {
  key: string;
  icon: IconName;
  /** May come from outside the hub: drawn as it really is. */
  title: string;
  kind: string;
  at: string;
  target: RowTarget;
}

/** The note of a thread as a row, for the list of references and the note. */
interface NoteEntry {
  version: number;
  updatedAt: string;
}

/** Everything a row needs of the screen around it. `onOpened` follows whatever is opened inside AZITO. */
export function useActivityRows(host: ActivityHost, onOpened: () => void, isVisible: boolean) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const chats = useChatSessions();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const { onOpenTask } = useWorkspaceTargets();
  const referenceTarget = useReferenceTargets(host, onOpened, isVisible);

  const opening = (open: () => void, panelId?: string): RowTarget => ({ run: () => openFrom(onOpened, open, panelId) });
  const reasonOf = (name: 'note' | 'wiki' | 'url' | 'conversation' | 'run'): RowTarget => ({ reason: t(`threadActivity.reason.${name}`) });

  const web = (url: string | null): RowTarget => (url !== null && isWebUrl(url) ? { href: url } : reasonOf('url'));

  const reference = (entry: ThreadReference): RowSpec | null => {
    if (!isKnownKind(entry)) return null;
    return {
      key: `reference:${entry.id}`,
      icon: referenceIcon(entry),
      title: referenceName(entry),
      kind: t(`threadActivity.kind.${entry.kind}`),
      at: entry.createdAt,
      target: referenceTarget(entry),
    };
  };

  const note = ({ version, updatedAt }: NoteEntry, threadId: number): RowSpec => ({
    key: `note:${threadId}:${version}`,
    icon: 'file-text',
    title: threadId === host.threadId ? t('threadActivity.kind.note') : t('threadActivity.noteOf', { id: threadId }),
    kind: t('threadActivity.kind.note'),
    at: updatedAt,
    target: reasonOf('note'),
  });

  const artifactRows: { [K in ThreadArtifact['kind']]: (artifact: Extract<ThreadArtifact, { kind: K }>) => RowSpec | null } = {
    pull_request: (a) => ({
      key: `reference:${a.referenceId}`, icon: 'merge', title: a.title || a.ref, kind: t('threadActivity.kind.pull_request'),
      at: a.at, target: web(a.url),
    }),
    note: (a) => note({ version: a.version, updatedAt: a.at }, a.threadId),
    wiki: (a) => ({
      key: `wiki:${a.proposalId}`, icon: 'file-text', title: a.title,
      kind: t(a.status === 'pending' ? 'threadActivity.wikiPending' : 'threadActivity.kind.wiki'), at: a.at, target: reasonOf('wiki'),
    }),
    reference: (a) => reference(a.reference),
  };

  const artifact = (entry: ThreadArtifact): RowSpec | null => (Object.prototype.hasOwnProperty.call(artifactRows, entry.kind)
    ? (artifactRows[entry.kind] as (a: ThreadArtifact) => RowSpec | null)(entry)
    : null);

  const conversation = (event: { sessionId: number; number: number; title: string | null }) => {
    const listed = host.detail.data?.conversationList.some((c) => c.id === event.sessionId);
    return {
      name: chats.find((chat) => chat.id === event.sessionId)?.title ?? event.title ?? t('chat:untitled', { number: event.number }),
      target: listed
        ? opening(() => host.selectConversation(event.sessionId), host.panelId('conversations', { threadId: host.threadId }))
        : reasonOf('conversation'),
    };
  };

  const run = (): RowTarget => {
    const projectId = host.detail.data?.projectId;
    return onOpenTask && typeof projectId === 'number' ? opening(() => onOpenTask(host.threadId, projectId)) : reasonOf('run');
  };

  type EventRow = Omit<RowSpec, 'key' | 'at'>;
  type EventRows = { [K in ThreadActivityEvent['kind']]: (event: Extract<ThreadActivityEvent, { kind: K }>) => EventRow | null };

  const aboutConversation = (label: string, event: { sessionId: number; number: number; title: string | null }, icon: IconName = 'transcript'): EventRow => {
    const { name, target } = conversation(event);
    return { icon, title: name, kind: label, target };
  };
  const aboutAction = (label: string, event: { actionKind: 'confirm' | 'todo'; title: string; choice: string | null }): EventRow => ({
    icon: 'circle-check',
    title: event.title,
    kind: [label, event.choice].filter(Boolean).join(': '),
    target: opening(() => openActions({ threadId: host.threadId }), panelDomId('', `actions:${host.threadId}`)),
  });
  const aboutWiki = (label: string, title: string): EventRow => ({ icon: 'file-text', title, kind: label, target: reasonOf('wiki') });
  const event = (name: ThreadActivityEvent['kind']): string => t(`threadActivity.event.${name}`);

  const eventRows: EventRows = {
    conversation_started: (e) => aboutConversation(event(e.kind), e),
    conversation_archived: (e) => aboutConversation(event(e.kind), e, 'archive'),
    turn_ended: (e) => aboutConversation(t(`threadActivity.turn.${e.state}`), e),
    question_answered: (e) => aboutConversation(event(e.kind), e, 'question'),
    run_started: (e) => ({ icon: 'play', title: t('threadActivity.run', { number: e.number }), kind: event(e.kind), target: run() }),
    run_ended: (e) => ({
      icon: 'stop', title: t('threadActivity.run', { number: e.number }),
      kind: `${event(e.kind)}: ${e.stoppedByPerson
        ? t('workflow.outcome.stopped')
        : e.nothingMerged ? t('workflow.outcome.nothing_merged') : t(`common:status.${e.status.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`, { defaultValue: e.status })}`,
      target: run(),
    }),
    step_ended: (e) => ({
      // A summary can be many lines; the row says the first.
      icon: 'check', title: e.summary?.split('\n')[0] || e.stepId, target: run(),
      kind: e.pushUnchecked ? `${event(e.kind)}: ${t('workflow.push.accepted_unchecked')}` : event(e.kind),
    }),
    action_created: (e) => aboutAction(event(e.kind), e),
    action_answered: (e) => aboutAction(event(e.kind), e),
    action_done: (e) => aboutAction(event(e.kind), e),
    action_withdrawn: (e) => aboutAction(event(e.kind), e),
    reference_added: (e) => {
      const row = reference(e.reference);
      return row && { icon: row.icon, title: row.title, kind: event(e.kind), target: row.target };
    },
    note_updated: (e) => ({ icon: 'file-text', title: t('threadActivity.kind.note'), kind: event(e.kind), target: reasonOf('note') }),
    wiki_proposed: (e) => aboutWiki(event(e.kind), e.title),
    wiki_applied: (e) => aboutWiki(event(e.kind), e.title),
    subthread_created: (e) => ({
      icon: 'fork', title: e.title, kind: event(e.kind),
      target: opening(() => openThread({ threadId: e.threadId, title: e.title, focus: true })),
    }),
    batch_item: (e) => ({
      icon: e.outcome === 'merged' ? 'check' : e.outcome === 'skipped' ? 'stop' : 'question',
      title: e.title, kind: t(`threadActivity.batchItem.${e.outcome}`),
      target: opening(() => openThread({ threadId: e.threadId, title: e.title, focus: true })),
    }),
    thread_archived: (e) => ({ icon: 'archive', title: e.title, kind: event(e.kind), target: null }),
  };

  /** Null for a kind this version does not know. */
  const history = (entry: ThreadActivityEvent): RowSpec | null => {
    if (!Object.prototype.hasOwnProperty.call(eventRows, entry.kind)) return null;
    const row = (eventRows[entry.kind] as (e: ThreadActivityEvent) => EventRow | null)(entry);
    return row && { ...row, key: entry.id, at: entry.at };
  };

  return { reference, note, artifact, history, t };
}
