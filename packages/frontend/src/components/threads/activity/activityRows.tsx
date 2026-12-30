import type { ThreadActivityEvent, ThreadArtifact, ThreadReference } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useServerPathApi } from '../../../hooks/useServerPath';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import { fileTabPath } from '../../../lib/serverPath';
import { panelDomId } from '../../frame/next/tabs/domIds';
import { useOpenActions } from '../../frame/next/useOpenActions';
import { useOpenThread } from '../../frame/next/useOpenThread';
import type { IconName } from '../../ui/Icon';
import { openFrom } from './openFrom';
import type { ActivityHost } from './threadActivityContext';

/** What pressing a row does: a page outside, something in AZITO, why it cannot be opened, or nothing to open. */
type RowTarget = { href: string } | { run: () => void } | { reason: string } | null;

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

const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url);
const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

function hostAndPath(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return pathname === '/' ? host : `${host}${pathname}`;
}

/** What a reference without a title is called. */
function targetName(reference: ThreadReference): string {
  switch (reference.kind) {
    case 'issue':
    case 'pull_request': return reference.target.ref;
    case 'file': return baseName(reference.target.path);
    case 'storage': return baseName(reference.target.key);
    case 'wiki': return reference.target.pageId;
    case 'thread': return `#${reference.target.threadId}`;
    case 'window': return `W-${reference.target.number}`;
    case 'url': return hostAndPath(reference.target.url);
  }
}

const REFERENCE_ICONS: Record<ThreadReference['kind'], IconName> = {
  issue: 'circle-check', pull_request: 'merge', file: 'file', storage: 'storage', wiki: 'file-text', thread: 'transcript',
  window: 'windows', url: 'link',
};

/** Everything a row needs of the screen around it. `onOpened` follows whatever is opened inside AZITO. */
export function useActivityRows(host: ActivityHost, onOpened: () => void) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const chats = useChatSessions();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const { onOpenTask } = useWorkspaceTargets();
  const serverPathApi = useServerPathApi();

  const opening = (open: () => void, panelId?: string): RowTarget => ({ run: () => openFrom(onOpened, open, panelId) });
  const reasonOf = (name: 'note' | 'wiki' | 'window' | 'url' | 'conversation' | 'run' | 'server'): RowTarget => ({ reason: t(`threadActivity.reason.${name}`) });

  const web = (url: string | null): RowTarget => (url !== null && isWebUrl(url) ? { href: url } : reasonOf('url'));

  const referenceTarget = (reference: ThreadReference): RowTarget => {
    switch (reference.kind) {
      case 'issue':
      case 'pull_request':
      case 'url': return web(reference.target.url);
      case 'storage': {
        const { projectId, key } = reference.target;
        const data = { projectId, filename: key, originalName: baseName(key) };
        return opening(() => host.open('storage-file', data, data.originalName), host.panelId('storage-file', data));
      }
      case 'file': {
        const { projectId, serverName, path } = reference.target;
        const api = serverPathApi(serverName);
        // The server's OS is not known yet.
        if (!api) return reasonOf('server');
        const data = { serverName, path: fileTabPath(api, path), projectId };
        return opening(() => host.open('file', data, baseName(path)), host.panelId('file', data));
      }
      case 'thread': {
        const { threadId } = reference.target;
        return opening(() => openThread({ threadId, title: reference.title || null, focus: true }));
      }
      case 'wiki': return reasonOf('wiki');
      case 'window': return reasonOf('window');
    }
  };

  const reference = (entry: ThreadReference): RowSpec | null => {
    if (!Object.prototype.hasOwnProperty.call(REFERENCE_ICONS, entry.kind)) return null;
    return {
      key: `reference:${entry.id}`,
      icon: REFERENCE_ICONS[entry.kind],
      title: entry.title || targetName(entry),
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
      kind: `${event(e.kind)}: ${t(`common:status.${e.status.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`, { defaultValue: e.status })}`,
      target: run(),
    }),
    step_ended: (e) => ({ icon: 'check', title: e.summary || e.stepId, kind: event(e.kind), target: run() }),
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
