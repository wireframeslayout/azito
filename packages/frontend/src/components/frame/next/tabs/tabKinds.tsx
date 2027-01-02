import type { TFunction } from 'i18next';
import { useContext } from 'react';
import ActionsTab from '../../../actions/ActionsTab';
import { countWaiting } from '../../../actions/waitingCount';
import { browserTabKey } from '../../../../lib/browserGroup';
import { isValidTerminalRef, terminalRefDisplayLabel } from '../../../../lib/terminalRef';
import ChatTab from '../../../chat/ChatTab';
import { fileIconFor } from '../../../files/fileIconFor';
import FileTabContent from '../../../files/FileTabContent';
import ReadScopeGate from '../../../ReadScopeGate';
import WorkflowRunTab from '../../../threads/workflow/WorkflowRunTab';
import ThreadArchive from '../../../threads/ThreadArchive';
import StorageFilePreview from '../../../StorageFilePreview';
import ActivityTab from '../../../threads/activity/ActivityTab';
import ReferencesTab from '../../../threads/references/ReferencesTab';
import { THREAD_ARCHIVE_TAB, threadTabScope } from '../../../threads/domIds';
import SubchatStart from '../../../threads/SubchatStart';
import ThreadChatPlace from '../../../threads/ThreadChatPlace';
import { ThreadContext } from '../../../threads/threadChatContext';
import AutomationTab from '../../../automations/form/AutomationTab';
import FireList from '../../../automations/fires/FireList';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingState } from '../../../ui';
import { useThreadAutomation } from '../../../automations/useThreadAutomation';
import NewThread from '../../../threads/NewThread';
import ThreadView from '../../../threads/ThreadView';
import BrowserTab from '../browser/BrowserTab';
import TerminalTab from '../terminal/TerminalTab';
import { terminalDataId, terminalRefOfData } from '../terminal/terminalTabData';
import { endBrowser } from '../browser/endBrowser';
import FilesTab from '../files/FilesTab';
import DiffTab from '../git/DiffTab';
import ProjectTab from '../project/ProjectTab';
import GitTab from '../git/GitTab';
import { panelDomId } from './domIds';
import { focusWhenUsable } from './focusWhenUsable';
import { diffTabId, gitTabId } from '../git/gitTabIds';
import type { CloseConfirm, FilesData, KnownTab, ProjectSectionId, ProjectWikiData, TabBodyProps, TabData, TabKind, TabKindName, TabTitleContext } from './tabTypes';

type Guard = (value: unknown) => boolean;
const text: Guard = (value) => typeof value === 'string' && value !== '';
const count: Guard = (value) => Number.isInteger(value) && (value as number) > 0;
const optional = (guard: Guard): Guard => (value) => value === undefined || guard(value);
const flag: Guard = (value) => typeof value === 'boolean';
const oneOf = (values: readonly string[]): Guard => (value) => values.includes(value as string);
const source: Guard = (value) => value === 'folder' || value === 'storage';
const place: Guard = (value) => {
  const saved = asRecord(value);
  return !!saved && count(saved.projectId) && optional(text)(saved.serverName) && optional(text)(saved.root) && optional(flag)(saved.outside);
};

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Reads exactly the fields of `D`: each has a guard (so none is forgotten), and no other is taken. */
function shape<D>(guards: { [K in keyof D]-?: Guard }): (data: unknown) => D | null {
  return (data) => {
    const source = asRecord(data);
    if (!source) return null;
    const entries = Object.entries(guards as Record<string, Guard>);
    if (!entries.every(([name, guard]) => guard(source[name]))) return null;
    return Object.fromEntries(entries.filter(([name]) => source[name] !== undefined).map(([name]) => [name, source[name]])) as D;
  };
}

/** What is asked before unsaved work is closed away; `name` names all of it. */
export function closeDirtyQuestion(name: string, t: TFunction): CloseConfirm {
  return {
    title: t('workspace:tab.closeDirtyTitle'),
    message: t('workspace:tab.closeDirtyMessage', { name }),
    confirmLabel: t('workspace:tab.closeDirtyConfirm'),
  };
}

function confirmDirtyClose({ dirty, name, t }: { dirty: boolean; name: string; t: TFunction }): CloseConfirm | null {
  return dirty ? closeDirtyQuestion(name, t) : null;
}

function ChatBody({ data, isVisible, open, setTitle }: TabBodyProps<TabData['chat']>) {
  return (
    <ThreadChatPlace tabKey={chatId(data)} isVisible={isVisible}>
      {(threadTitle) => (
        <ChatTab
          projectId={data.projectId}
          sessionId={data.sessionId}
          isVisible={isVisible}
          threadTitle={threadTitle}
          onOpenSession={(sessionId, title) => open('chat', { projectId: data.projectId, sessionId }, title)}
          onTitle={setTitle}
        />
      )}
    </ThreadChatPlace>
  );
}

function ThreadBody({ data, isVisible, open, close, setData, setTitle, setDirty, setWatched, setHidesRow, closeThrough }: TabBodyProps<TabData['thread']>) {
  return (
    <ThreadView
      threadId={data.threadId}
      sessionId={data.sessionId}
      showRun={data.showRun}
      onRunShown={() => setData({ threadId: data.threadId, showRun: undefined })}
      showActions={data.showActions}
      onActionsShown={() => setData({ threadId: data.threadId, showActions: undefined })}
      isVisible={isVisible}
      onSelectSession={(sessionId) => setData({ threadId: data.threadId, sessionId })}
      onTitle={setTitle}
      onClose={close}
      open={open}
      setDirty={setDirty}
      setWatched={setWatched}
      setHidesRow={setHidesRow}
      closeThrough={closeThrough}
    />
  );
}

/** What the thread around the tabs draws: its tabs hold nothing of it themselves. */
function ConversationsBody({ isVisible }: TabBodyProps<TabData['conversations']>) {
  const context = useContext(ThreadContext);
  if (!context) throw new Error('A conversations tab outside a thread');
  return context.renderChat(isVisible);
}

const newChatId = (data: TabData['new-chat']): string => `new-chat:${data.threadId}`;

function NewChatBody({ data, isVisible, close, replace }: TabBodyProps<TabData['new-chat']>) {
  return (
    <SubchatStart
      isVisible={isVisible}
      close={close}
      onMade={(conversation, title, seen) => {
        const scope = threadTabScope(data.threadId);
        // The keyboard goes with the tab when it was in the form (a send leaves it on nothing).
        const focused = document.activeElement;
        const had = seen && (focused === document.body || !!document.getElementById(panelDomId(scope, newChatId(data)))?.contains(focused));
        replace('chat', conversation, title);
        if (had) focusWhenUsable(() => document.getElementById(panelDomId(scope, chatId(conversation))));
      }}
    />
  );
}

function ActivityBody({ isVisible }: TabBodyProps<TabData['activity']>) {
  return <ActivityTab isVisible={isVisible} />;
}

function ReferencesBody({ isVisible, setDirty }: TabBodyProps<TabData['references']>) {
  return (
    <ReadScopeGate>
      <ReferencesTab isVisible={isVisible} setDirty={setDirty} />
    </ReadScopeGate>
  );
}

function WorkflowBody({ data, isVisible, setData }: TabBodyProps<TabData['workflow']>) {
  return (
    <ReadScopeGate>
      <WorkflowRunTab runId={data.runId} isVisible={isVisible} onSelectRun={(runId) => setData({ threadId: data.threadId, runId })} />
    </ReadScopeGate>
  );
}

function AutomationFires({ data, isVisible, open }: TabBodyProps<TabData['automation-fires']>) {
  const { t } = useTranslation('automations');
  const { automation, error, reload } = useThreadAutomation(data.threadId, true, isVisible);
  if (automation) return <FireList automation={automation} isVisible={isVisible} open={open} />;
  if (error) return <div role="alert"><EmptyState title={t('bar.loadFailed')} description={error.error} action={<Button size="sm" onClick={reload}>{t('retry')}</Button>} /></div>;
  return automation === null ? <EmptyState title={t('code.automation_not_found')} /> : <LoadingState />;
}

function AutomationFiresBody(props: TabBodyProps<TabData['automation-fires']>) {
  return (
    <ReadScopeGate>
      <AutomationFires {...props} />
    </ReadScopeGate>
  );
}

const firesId = (data: TabData['automation-fires']): string => `automation-fires:${data.threadId}`;
const workflowId = (data: TabData['workflow']): string => `workflow:${data.threadId}`;
const referencesId = (data: TabData['references']): string => `references:${data.threadId}`;
const activityId = (data: TabData['activity']): string => `activity:${data.threadId}`;
const conversationsId = (data: TabData['conversations']): string => `conversations:${data.threadId}`;
const threadName = (data: TabData['thread'], { threads }: TabTitleContext): string | null =>
  threads.find((thread) => thread.id === data.threadId)?.title ?? null;

const chatId = (data: TabData['chat']): string => (data.sessionId === undefined ? `chat:list:${data.projectId}` : `chat:${data.sessionId}`);
const threadTabId = (data: TabData['thread']): string => `thread:${data.threadId}`;
const storageFileId = (data: TabData['storage-file']): string => `storage-file:${data.projectId}:${data.filename}`;

const diffRequest: Guard = (value) => {
  const saved = asRecord(value);
  return !!saved && count(saved.at) && optional(text)(saved.file) && optional(flag)(saved.untracked);
};

/** A diff is of a folder; only one of a thread may still be without it. */
const parseDiff = shape<TabData['diff']>({
  serverName: optional(text), path: optional(text), baseBranch: optional(text), projectId: optional(count),
  threadId: optional(count), commit: optional(text), request: optional(diffRequest), outside: optional(flag),
  untracked: optional(flag), worktree: optional(flag),
});

const parseFiles = shape<FilesData>({
  source, place: optional(place), path: optional(text), storageKey: optional(text), storageName: optional(text),
  listHidden: optional(flag), listWidth: optional(count),
});

const parseProjectGit = shape<NonNullable<TabData['project']['git']>>({ serverName: optional(text), path: optional(text) });

const SECTION_IDS: Record<ProjectSectionId, true> = {
  wiki: true, skills: true, workflows: true, files: true, git: true, threads: true, repositories: true, settings: true,
};

const parseNamed = shape<{ name?: string }>({ name: optional(text) });

const wikiView: Guard = (value) => value === 'pages' || value === 'proposals' || value === 'history';
const wikiScope: Guard = (value) => typeof value === 'string' && /^(all|global|[1-9]\d*)$/.test(value);
const wikiPage: Guard = (value) => {
  const saved = asRecord(value);
  return !!saved && text(saved.pageId) && optional(count)(saved.projectId);
};
const parseProjectWiki = shape<ProjectWikiData>({
  view: optional(wikiView), scope: optional(wikiScope), page: optional(wikiPage), proposalId: optional(count),
});

/** What cannot be read of a project's tab is left out by itself: the tab is not lost with it. */
function parseProject(value: unknown): TabData['project'] | null {
  const saved = asRecord(value);
  if (!saved || !optional(count)(saved.projectId)) return null;
  const projectId = saved.projectId as number | undefined;
  const section = typeof saved.section === 'string' && Object.prototype.hasOwnProperty.call(SECTION_IDS, saved.section)
    ? (saved.section as ProjectSectionId)
    : undefined;
  let files = parseFiles(saved.files);
  // A folder of another project is not of this one, nor is the file chosen in it.
  if (files?.place && files.place.projectId !== projectId) {
    files = { source: files.source, listHidden: files.listHidden, listWidth: files.listWidth };
  }
  const git = parseProjectGit(saved.git);
  const repositoriesRecord = asRecord(saved.repositories);
  const repositoryId = repositoriesRecord?.repositoryId;
  const repositories = repositoriesRecord && (repositoryId === undefined || optional(count)(repositoryId))
    ? { ...(repositoryId !== undefined && { repositoryId: repositoryId as number }) } : undefined;
  const wiki = parseProjectWiki(saved.wiki);
  const workflows = parseNamed(saved.workflows);
  const skills = parseNamed(saved.skills);
  return {
    ...(projectId !== undefined && { projectId }), ...(section && { section }), ...(files && { files }), ...(git && { git }),
    ...(repositories && { repositories }), ...(wiki && { wiki }), ...(workflows && { workflows }), ...(skills && { skills }),
  };
}

const projectTabId = (data: TabData['project']): string => `project:${data.projectId ?? 'all'}`;
const projectName = (data: TabData['project'], { projects }: TabTitleContext): string | null =>
  projects.find((project) => project.id === data.projectId)?.name ?? null;

/** The one tab there is for making a thread. */
export const NEW_THREAD_TAB = 'new-thread';

const actionsId = (data: TabData['actions']): string => (data.threadId === undefined ? 'actions' : `actions:${data.threadId}`);

function ActionsBody({ data, isVisible, setHidesRow }: TabBodyProps<TabData['actions']>) {
  return <ActionsTab threadId={data.threadId} isVisible={isVisible} onCover={setHidesRow} />;
}

const threadActionsId = (data: TabData['thread-actions']): string => `thread-actions:${data.threadId}:${data.list}`;

function ThreadActionsBody({ data, isVisible }: TabBodyProps<TabData['thread-actions']>) {
  return <ActionsTab threadId={data.threadId} only={data.list} isVisible={isVisible} />;
}

/** "Confirmations 6": the number the list of the tab has. One that could not be counted is not said to be none. */
function threadActionsTitle({ threadId, list }: TabData['thread-actions'], _saved: string | null, { t, waiting }: TabTitleContext): string {
  const count = waiting ? countWaiting(waiting.items, list, threadId) : 0;
  const unknown = !waiting || (count === 0 && (waiting.unavailable.length > 0 || waiting.total > waiting.items.length));
  return unknown ? t(`workspace:actions.kind.${list}Unknown`) : t(`workspace:actions.kind.${list}`, { count });
}

function ThreadArchiveBody({ isVisible }: TabBodyProps<TabData['thread-archive']>) {
  return (
    <ReadScopeGate>
      <ThreadArchive isVisible={isVisible} />
    </ReadScopeGate>
  );
}

const automationId = (data: TabData['automation']): string => `automation:${data.automationId ?? 'new'}`;

function AutomationBody(props: TabBodyProps<TabData['automation']>) {
  return (
    <ReadScopeGate>
      <AutomationTab {...props} />
    </ReadScopeGate>
  );
}

function NewThreadBody({ data, isVisible, close, replace, setData }: TabBodyProps<TabData['new-thread']>) {
  return (
    <ReadScopeGate>
      <NewThread
        projectId={data.projectId}
        serverName={data.serverName}
        cwd={data.cwd}
        isVisible={isVisible}
        onPlaceTaken={() => setData({ projectId: undefined, serverName: undefined, cwd: undefined })}
        onMade={(thread, title) => {
          // The keyboard goes with the tab when it was in the form (a send leaves it on nothing).
          const focused = document.activeElement;
          const had = focused === document.body || !!document.getElementById(panelDomId('', NEW_THREAD_TAB))?.contains(focused);
          replace('thread', thread, title);
          if (had) focusWhenUsable(() => document.getElementById(panelDomId('', threadTabId(thread))));
        }}
        onCancel={close}
        onAutomation={(projectId) => {
          replace('automation', { projectId });
          focusWhenUsable(() => document.getElementById(panelDomId('', automationId({ projectId }))));
        }}
      />
    </ReadScopeGate>
  );
}

const renameServerField = <D extends { serverName?: string }>(data: D, currentName: (name: string) => string): D =>
  (data.serverName === undefined ? data : { ...data, serverName: currentName(data.serverName) });

const fileId = (data: TabData['file']): string => `file:${data.serverName}:${data.path}`;

function FileBody({ data, close, setDirty }: TabBodyProps<TabData['file']>) {
  return (
    <FileTabContent
      tabId={fileId(data)}
      serverName={data.serverName}
      filePath={data.path}
      projectId={data.projectId}
      line={data.line}
      onClose={close}
      onDirtyChange={setDirty}
    />
  );
}

function StorageFileBody({ data, setDirty }: TabBodyProps<TabData['storage-file']>) {
  return <StorageFilePreview projectId={data.projectId} filename={data.filename} originalName={data.originalName} onDirtyChange={setDirty} />;
}

const terminalShape = shape<TabData['terminal']>({
  serverName: text, pane: count, windowId: optional(count), ref: optional(text), projectId: optional(count),
});
function parseTerminal(saved: unknown): TabData['terminal'] | null {
  const data = terminalShape(saved);
  if (!data || (data.windowId === undefined) === (data.ref === undefined)) return null;
  return isValidTerminalRef(terminalRefOfData(data)) ? data : null;
}

const browserId = (data: TabData['browser']): string => browserTabKey(data.serverName, data.groupId);

const filesId = (data: TabData['files']): string => `files:${data.id}`;
const filesName = (data: TabData['files']): string | undefined =>
  (data.source === 'storage' ? data.storageName : data.path?.split(/[\\/]/).filter(Boolean).pop());

/** Everything that differs between the kinds of tab. */
export const TAB_KINDS: { [K in TabKindName]: TabKind<TabData[K]> } = {
  chat: {
    parse: shape<TabData['chat']>({ projectId: count, sessionId: optional(count) }),
    idOf: chatId,
    watchedId: chatId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (data, savedTitle, { t, chats }) => {
      const chat = chats.find((c) => c.id === data.sessionId);
      if (chat) return chat.title ?? t('chat:untitled', { number: chat.number });
      return savedTitle ?? t('workspace:tab.labels.chat');
    },
    icon: () => ({ name: 'transcript' }),
    Body: ChatBody,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'any',
  },
  thread: {
    closesToList: true,
    parse: shape<TabData['thread']>({ threadId: count, sessionId: optional(count), showRun: optional(count), showActions: optional(oneOf(['confirm', 'todo'])) }),
    idOf: threadTabId,
    watchedId: (data) => (data.sessionId === undefined ? threadTabId(data) : `chat:${data.sessionId}`),
    threadOf: (data) => data.threadId,
    renameServer: (data) => data,
    // A thread of a conversation that has no name yet has an empty title.
    listed: { in: 'threads', name: threadName },
    title: (data, savedTitle, context) => (threadName(data, context) ?? savedTitle) || `#${data.threadId}`,
    icon: () => ({ name: 'transcript' }),
    Body: ThreadBody,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'screen',
  },
  file: {
    parse: shape<TabData['file']>({ serverName: text, path: text, projectId: optional(count), line: optional(count) }),
    idOf: fileId,
    watchedId: fileId,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (data, savedTitle) => savedTitle ?? data.path,
    icon: (_data, title) => {
      const { icon, color } = fileIconFor(title);
      return { name: icon, color };
    },
    Body: FileBody,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'any',
  },
  'storage-file': {
    parse: shape<TabData['storage-file']>({ projectId: count, filename: text, originalName: text }),
    idOf: storageFileId,
    watchedId: storageFileId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (data) => data.originalName,
    icon: (data) => {
      const { icon, color } = fileIconFor(data.originalName);
      return { name: icon, color };
    },
    Body: StorageFileBody,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'any',
  },
  diff: {
    parse: (value) => {
      const data = parseDiff(value);
      return data && (data.threadId !== undefined || (data.serverName !== undefined && data.path !== undefined)) ? data : null;
    },
    idOf: diffTabId,
    watchedId: diffTabId,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (data, _savedTitle, { t }) => t('workspace:tab.labels.diff', { base: data.commit?.slice(0, 7) ?? (data.baseBranch || 'HEAD') }),
    icon: () => ({ name: 'kanban' }),
    Body: DiffTab,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'any',
  },
  git: {
    parse: shape<TabData['git']>({ threadId: count, projectId: optional(count), serverName: optional(text), path: optional(text), outside: optional(flag) }),
    idOf: gitTabId,
    watchedId: gitTabId,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (data) => {
      const folder = data.path?.split(/[\\/]/).filter(Boolean).pop();
      return folder === undefined ? 'Git' : `Git: ${folder}`;
    },
    icon: () => ({ name: 'git-commit' }),
    Body: GitTab,
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  actions: {
    parse: shape<TabData['actions']>({ threadId: optional(count) }),
    idOf: actionsId,
    watchedId: actionsId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (data, _savedTitle, { t }) => (data.threadId === undefined
      ? t('workspace:actions.title')
      : t('workspace:actions.titleOf', { id: data.threadId })),
    icon: () => ({ name: 'circle-check' }),
    Body: ActionsBody,
    // What was chosen is kept: nothing is lost by closing.
    closeConfirm: () => null,
    closable: true,
    level: 'screen',
  },
  'thread-actions': {
    parse: shape<TabData['thread-actions']>({ threadId: count, list: oneOf(['confirm', 'todo']) }),
    idOf: threadActionsId,
    watchedId: threadActionsId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: threadActionsTitle,
    icon: ({ list }) => ({ name: list === 'confirm' ? 'question' : 'tasks' }),
    Body: ThreadActionsBody,
    // What was chosen is kept: nothing is lost by closing.
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  conversations: {
    parse: shape<TabData['conversations']>({ threadId: count }),
    idOf: conversationsId,
    watchedId: conversationsId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:frame.next.tabs.conversations'),
    icon: () => ({ name: 'transcript' }),
    Body: ConversationsBody,
    closeConfirm: () => null,
    closable: false,
    level: 'thread',
  },
  'new-chat': {
    parse: shape<TabData['new-chat']>({ threadId: count }),
    idOf: newChatId,
    watchedId: newChatId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:thread.subchat'),
    icon: () => ({ name: 'transcript' }),
    Body: NewChatBody,
    // What was written is kept as a draft.
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  'thread-archive': {
    parse: shape<TabData['thread-archive']>({}),
    idOf: () => THREAD_ARCHIVE_TAB,
    watchedId: () => THREAD_ARCHIVE_TAB,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:threadArchive.title'),
    icon: () => ({ name: 'archive' }),
    Body: ThreadArchiveBody,
    closeConfirm: () => null,
    closable: true,
    level: 'screen',
  },
  references: {
    parse: shape<TabData['references']>({ threadId: count }),
    idOf: referencesId,
    watchedId: referencesId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:threadReferences.title'),
    icon: () => ({ name: 'link' }),
    Body: ReferencesBody,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'thread',
  },
  activity: {
    parse: shape<TabData['activity']>({ threadId: count }),
    idOf: activityId,
    watchedId: activityId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:threadActivity.title'),
    icon: () => ({ name: 'history' }),
    Body: ActivityBody,
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  'automation-fires': {
    parse: shape<TabData['automation-fires']>({ threadId: count }),
    idOf: firesId,
    watchedId: firesId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('automations:fires.label'),
    icon: () => ({ name: 'history' }),
    Body: AutomationFiresBody,
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  workflow: {
    parse: shape<TabData['workflow']>({ threadId: count, runId: optional(count) }),
    idOf: workflowId,
    watchedId: workflowId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (_data, _savedTitle, { t }) => t('workspace:workflow.run.tab'),
    icon: () => ({ name: 'play' }),
    Body: WorkflowBody,
    closeConfirm: () => null,
    closable: true,
    level: 'thread',
  },
  files: {
    parse: shape<TabData['files']>({
      id: text, threadId: count, source, place: optional(place),
      path: optional(text), storageKey: optional(text), storageName: optional(text), listHidden: optional(flag), listWidth: optional(count),
    }),
    idOf: filesId,
    watchedId: filesId,
    threadOf: () => null,
    renameServer: (data, currentName) => (data.place?.serverName === undefined
      ? data
      : { ...data, place: { ...data.place, serverName: currentName(data.place.serverName) } }),
    title: (data, _savedTitle, { t }) => filesName(data) ?? t(`workspace:threadFiles.${data.source}`),
    icon: (data) => {
      const name = filesName(data);
      if (name === undefined) return { name: data.source === 'storage' ? 'storage' : 'folder-open' };
      const { icon, color } = fileIconFor(name);
      return { name: icon, color };
    },
    Body: FilesTab,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'thread',
  },
  'new-thread': {
    parse: shape<TabData['new-thread']>({ projectId: optional(count), serverName: optional(text), cwd: optional(text) }),
    idOf: () => NEW_THREAD_TAB,
    watchedId: () => NEW_THREAD_TAB,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (_data, _savedTitle, { t }) => t('workspace:newThread.title'),
    icon: () => ({ name: 'plus' }),
    Body: NewThreadBody,
    // What was written is kept as a draft.
    closeConfirm: () => null,
    closable: true,
    level: 'screen',
  },
  automation: {
    parse: shape<TabData['automation']>({ automationId: optional(count), projectId: optional(count), workflow: optional(text) }),
    idOf: automationId,
    watchedId: automationId,
    threadOf: () => null,
    renameServer: (data) => data,
    title: (data, _savedTitle, { t }) => t(data.automationId === undefined ? 'automations:tab.new' : 'automations:tab.edit'),
    icon: () => ({ name: 'workflow' }),
    Body: AutomationBody,
    // What was written is kept as a draft.
    closeConfirm: () => null,
    closable: true,
    level: 'screen',
  },
  project: {
    closesToList: true,
    parse: parseProject,
    idOf: projectTabId,
    watchedId: projectTabId,
    threadOf: () => null,
    renameServer: (data, currentName) => ({
      ...data,
      ...(data.files?.place?.serverName !== undefined && {
        files: { ...data.files, place: { ...data.files.place, serverName: currentName(data.files.place.serverName) } },
      }),
      ...(data.git && { git: renameServerField(data.git, currentName) }),
    }),
    listed: { in: 'projects', name: projectName },
    title: (data, savedTitle, context) => (data.projectId === undefined
      ? context.t('workspace:projectTab.all')
      : projectName(data, context) ?? savedTitle ?? `#${data.projectId}`),
    icon: () => ({ name: 'projects' }),
    Body: ProjectTab,
    closeConfirm: confirmDirtyClose,
    closable: true,
    level: 'screen',
  },
  terminal: {
    parse: parseTerminal,
    idOf: terminalDataId,
    watchedId: terminalDataId,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (data, savedTitle) => savedTitle || terminalRefDisplayLabel(terminalRefOfData(data)),
    icon: () => ({ name: 'terminal' }),
    Body: TerminalTab,
    // The window and what runs in it stay.
    closeConfirm: () => null,
    closable: true,
    level: 'any',
  },
  browser: {
    parse: shape<TabData['browser']>({ serverName: text, groupId: text, pageId: optional(text) }),
    idOf: browserId,
    watchedId: browserId,
    threadOf: () => null,
    renameServer: renameServerField,
    title: (_data, savedTitle, { t }) => savedTitle || t('workspace:frame.next.browser.title'),
    icon: () => ({ name: 'browser' }),
    Body: BrowserTab,
    // The browser stays on the hub, which closes it a while after the last one has stopped using it.
    closeConfirm: () => null,
    end: endBrowser,
    closable: true,
    level: 'any',
  },
};

/** The key of the tab that shows a project. */
export const projectTabKey = (projectId: number): string => TAB_KINDS.project.idOf({ projectId });

export function isKindName(value: unknown): value is TabKindName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TAB_KINDS, value);
}

/** The entry for a tab, typed to be called with that tab's own data. */
export function kindFor(tab: Pick<KnownTab, 'kind'>): TabKind<KnownTab['data']> {
  return TAB_KINDS[tab.kind] as unknown as TabKind<KnownTab['data']>;
}
