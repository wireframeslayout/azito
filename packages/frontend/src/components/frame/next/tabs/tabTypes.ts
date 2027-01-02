import type { ComponentType } from 'react';
import type { TFunction } from 'i18next';
import type { LayoutNode } from '../../../../hooks/paneLayoutTree';
import type { WaitingRead } from '../../../actions/actionTypes';
import type { ListKind } from '../../../actions/listModel';
import type { ThreadSummary } from '../../../../hooks/useThreads';
import type { ChatSession } from '../../../chat/sessionTypes';
import type { ScopeFilter, WikiView } from '../../../settings/wiki/wikiTypes';
import type { Place } from '../../../threads/useThreadPlace';
import type { IconName } from '../../../ui/Icon';

/** What a list of files has chosen: a folder of a server or the storage, the file in it, and the list's size. */
export interface FilesData {
  source: 'folder' | 'storage';
  /** Absent until the owner says where to start, or one is chosen. */
  place?: Place;
  /** The chosen file of the folder. */
  path?: string;
  /** The chosen file of the storage, and what it is called. */
  storageKey?: string;
  storageName?: string;
  listHidden?: boolean;
  listWidth?: number;
}

export type ProjectSectionId = 'wiki' | 'skills' | 'workflows' | 'files' | 'git' | 'threads' | 'repositories' | 'settings';

/** What the wiki of a project's tab is looking at: numbers, never a title or what was written. */
export interface ProjectWikiData {
  view?: Exclude<WikiView, 'settings'>;
  scope?: ScopeFilter;
  /** Without `projectId`, a page of the whole. */
  page?: { projectId?: number; pageId: string };
  proposalId?: number;
}

/** What each kind of tab keeps. A kind added here does not type-check until the table has its entry. */
export interface TabData {
  /** A conversation, or (without `sessionId`) the project's list of them. */
  chat: { projectId: number; sessionId?: number };
  /** A thread, with the conversation last looked at in it. */
  thread: { threadId: number; sessionId?: number; /** Asked for with the tab, and taken off once done. */ showRun?: number; /** Likewise. */ showActions?: ListKind };
  file: { serverName: string; path: string; projectId?: number; line?: number };
  'storage-file': { projectId: number; filename: string; originalName: string };
  /**
   * The changes of a folder, or of one commit of it. One opened inside a thread says its thread, and is without a folder
   * until the thread has said where to start.
   */
  diff: {
    serverName?: string;
    path?: string;
    baseBranch?: string;
    projectId?: number;
    threadId?: number;
    commit?: string;
    /** What was last asked of the tab: a new `at` asks again, with the file to show if any. */
    request?: { at: number; file?: string; untracked?: boolean };
    /** The project was chosen among those that are not the thread's. */
    outside?: boolean;
    /** Opened from a project's Git view: the files git does not track are listed too. */
    untracked?: boolean;
    /** With it, whether the folder is a working tree beside the project's working folder. */
    worktree?: boolean;
  };
  /** The branch, pull request, changes and commits of a folder, inside a thread's own tabs only. */
  git: { threadId: number; projectId?: number; serverName?: string; path?: string; outside?: boolean };
  /** What waits to be decided: all of it, or what is of one thread and its sub-threads. */
  actions: { threadId?: number };
  /** What waits to be decided of one kind, of a thread and its sub-threads, inside its own tabs only. */
  'thread-actions': { threadId: number; list: ListKind };
  /** The fires of a thread's automation, inside its own tabs only. */
  'automation-fires': { threadId: number };
  /** The conversations of a thread, inside its own tabs only. */
  conversations: { threadId: number };
  /** The form for another conversation of a thread, inside its own tabs only. */
  'new-chat': { threadId: number };
  /** The archived threads. */
  'thread-archive': Record<string, never>;
  /** What a thread uses, and its note, inside its own tabs only. */
  references: { threadId: number };
  /** What a thread made, used, changed and did, inside its own tabs only. */
  activity: { threadId: number };
  /** A workflow run of a thread, inside its own tabs only; without `runId`, the newest. */
  workflow: { threadId: number; runId?: number };
  /** The files of a folder or of the storage, inside a thread: the list and the chosen file. */
  files: FilesData & {
    /** Made when opened: the tab stays the same tab whatever is chosen in it. */
    id: string;
    threadId: number;
  };
  /**
   * The form for a new thread. The project, and the folder of one of its servers, that it was asked for from: kept until
   * the form has taken them.
   */
  'new-thread': { projectId?: number; serverName?: string; cwd?: string };
  /**
   * The form of an automation: of the one being changed, or of a new one of a project, with the workflow it was asked for
   * with (kept until the form has taken it). Numbers and a name of a workflow only; what is written is a draft.
   */
  automation: { automationId?: number; projectId?: number; workflow?: string };
  /** A project's own screen; without `projectId`, what is of no project. */
  project: {
    projectId?: number;
    /** Absent: the first one. */
    section?: ProjectSectionId;
    files?: FilesData;
    git?: { serverName?: string; path?: string };
    repositories?: { repositoryId?: number };
    wiki?: ProjectWikiData;
    workflows?: { name?: string };
    skills?: { name?: string };
  };
  /** A pane of a window on a server, by the window's number or (not registered) by its ref: exactly one of the two. */
  terminal: { serverName: string; pane: number; windowId?: number; ref?: string; projectId?: number };
  /** A browser on a server, with the page last looked at in it. */
  browser: { serverName: string; groupId: string; pageId?: string };
}

export type TabKindName = keyof TabData;

/** Where a tab is opened: in the pane last touched, or beside or under it. */
export type OpenPlace = 'here' | 'right' | 'down';

/** The screen's own tabs are not put under one another. */
export type OpenTab<P extends OpenPlace = 'here' | 'right'> = <K extends TabKindName>(kind: K, data: TabData[K], title?: string | null, place?: P) => void;

export interface CloseConfirm {
  title: string;
  message: string;
  confirmLabel: string;
}

/** A second way to close, in the tab's menu: it also ends what the tab shows, for every other place too. */
export interface TabEnd<D> {
  label(t: TFunction): string;
  confirm(t: TFunction): CloseConfirm;
  /** What to tell the person where it could not be done; null when it was. */
  run(data: D, t: TFunction): Promise<string | null>;
}

/** Takes a tab away once it may go: called with what removes it, after anything it asked has been answered. */
export type RemoveThrough = (remove: () => void) => void;

export interface TabBodyProps<D> {
  data: D;
  isVisible: boolean;
  open: OpenTab;
  close(): void;
  /** Puts another tab where this one is, in its pane; the selection stays where it was. */
  replace: OpenTab;
  /** Changes what this tab keeps, without selecting it: a field named with `undefined` is let go. */
  setData(data: D): void;
  setTitle(title: string): void;
  /** `names`: what would be lost, where the tab's own title does not say it. */
  setDirty(dirty: boolean, names?: readonly string[]): void;
  /** As `close`, the removing being done by `through`. */
  closeThrough(through: RemoveThrough): void;
  /** On a narrow screen: the content has a "back" of its own, and the bar that stands for the row of tabs is left out. */
  setHidesRow(hides: boolean): void;
  /** What counts as watched while the tab is selected, in place of what its saved value says; null for that again. */
  setWatched(id: string | null): void;
}

export interface TabTitleContext {
  t: TFunction;
  /** The open conversations: a tab not drawn yet follows a rename too. */
  chats: readonly ChatSession[];
  /** The listed threads, likewise. */
  threads: readonly ThreadSummary[];
  projects: readonly { id: number; name: string }[];
  /** Everything that waits for the user; null before it is read, and where it may not be. */
  waiting: WaitingRead | null;
}

/** Where a kind of tab may be: among the screen's own tabs only, inside a thread only, or both. */
export type KindLevel = 'screen' | 'thread' | 'any';

export interface TabKind<D> {
  /** Reads a saved value; null when its shape is not this kind's (the tab is kept as it is). */
  parse(data: unknown): D | null;
  /** The same thing has the same string. */
  idOf(data: D): string;
  /** The id that counts as watched while the tab is selected (`chat:<n>` hushes that conversation). */
  watchedId(data: D): string;
  /** The thread all of which counts as watched; null for a tab of something else. */
  threadOf(data: D): number | null;
  /** The data with a merged server's old name replaced by the current one. */
  renameServer(data: D, currentName: (name: string) => string): D;
  title(data: D, savedTitle: string | null, context: TabTitleContext): string;
  /** The name a list gives it now, to be saved too: the list may stop naming it. Null when none does. */
  listed?: { in: 'threads' | 'projects'; name(data: D, context: TabTitleContext): string | null };
  icon(data: D, title: string): { name: IconName; color?: string };
  Body: ComponentType<TabBodyProps<D>>;
  closable: boolean;
  /** Closed on a narrow screen, it leaves one on the list of threads (a place of its own), not one step back. */
  closesToList?: true;
  level: KindLevel;
  /** What to ask before closing; null to close without asking. */
  closeConfirm(state: { dirty: boolean; name: string; t: TFunction }): CloseConfirm | null;
  /** For a kind whose content lives on after the tab is closed. */
  end?: TabEnd<D>;
}

interface TabCommon {
  /** Unique among the tabs; a readable tab's is the `idOf` of its data. */
  key: string;
  /** Unique too, and the only thing of a tab that goes into the history. */
  no: number;
  title: string | null;
  openerId: string | null;
}

export type KnownTab = {
  [K in TabKindName]: TabCommon & {
    status: 'ok';
    kind: K;
    data: TabData[K];
    /** The entry as it was saved, so that fields a newer version added are written back. */
    raw: Record<string, unknown> | null;
  };
}[TabKindName];

/** A saved entry this version cannot read: written back exactly as it was. */
export interface UnknownTabEntry extends TabCommon {
  status: 'unknown';
  raw: unknown;
}

export type NextTab = KnownTab | UnknownTabEntry;

/** How the tabs are split between the panes. The selected tab of a pane is the pane's `activeTabId`. */
export interface TabsLayout {
  root: LayoutNode;
  /** The pane last touched: its selected tab is the one that counts as selected. */
  focusedPaneId: string;
}

export interface TabsState {
  /** In the order the panes show them, left to right. */
  tabs: NextTab[];
  layout: TabsLayout;
}
