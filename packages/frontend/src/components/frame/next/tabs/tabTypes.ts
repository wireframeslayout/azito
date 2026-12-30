import type { ComponentType } from 'react';
import type { TFunction } from 'i18next';
import type { LayoutNode } from '../../../../hooks/paneLayoutTree';
import type { ThreadSummary } from '../../../../hooks/useThreads';
import type { ChatSession } from '../../../chat/sessionTypes';
import type { Place } from '../../../threads/useThreadPlace';
import type { IconName } from '../../../ui/Icon';

/** What each kind of tab keeps. A kind added here does not type-check until the table has its entry. */
export interface TabData {
  /** A conversation, or (without `sessionId`) the project's list of them. */
  chat: { projectId: number; sessionId?: number };
  /** A thread, with the conversation last looked at in it. */
  thread: { threadId: number; sessionId?: number };
  file: { serverName: string; path: string; projectId?: number; line?: number };
  'storage-file': { projectId: number; filename: string; originalName: string };
  diff: { serverName: string; path: string; baseBranch?: string; projectId?: number };
  /** What waits to be decided: all of it, or what is of one thread and its sub-threads. */
  actions: { threadId?: number };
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
  /** The files of a folder or of the storage, inside a thread: the list and the chosen file. */
  files: {
    /** Made when opened: the tab stays the same tab whatever is chosen in it. */
    id: string;
    threadId: number;
    source: 'folder' | 'storage';
    /** Absent until the thread says where to start, or one is chosen. */
    place?: Place;
    /** The chosen file of the folder. */
    path?: string;
    /** The chosen file of the storage, and what it is called. */
    storageKey?: string;
    storageName?: string;
    listHidden?: boolean;
    listWidth?: number;
  };
  /** The form for a new thread. `projectId`: the project it was asked for from, until the form has taken it. */
  'new-thread': { projectId?: number };
  /** A browser on a server, with the page last looked at in it. */
  /** `made`: this tab opened it as a new one; without it, someone else did. */
  browser: { serverName: string; groupId: string; pageId?: string; made?: boolean };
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
  /**
   * Where given, closing the tab need not let go of what it holds: `confirmLabel` then closes the tab alone, and this
   * closes it and lets go.
   */
  releaseLabel?: string;
}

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
  /** What counts as watched while the tab is selected, in place of what its saved value says; null for that again. */
  setWatched(id: string | null): void;
}

export interface TabTitleContext {
  t: TFunction;
  /** The open conversations: a tab not drawn yet follows a rename too. */
  chats: readonly ChatSession[];
  /** The listed threads, likewise. */
  threads: readonly ThreadSummary[];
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
  listedName?(data: D, context: TabTitleContext): string | null;
  icon(data: D, title: string): { name: IconName; color?: string };
  Body: ComponentType<TabBodyProps<D>>;
  closable: boolean;
  level: KindLevel;
  /** What to ask before closing; null to close without asking. `isLast`: no other open tab holds the same thing. */
  closeConfirm(state: { data: D; isLast: boolean; dirty: boolean; name: string; t: TFunction }): CloseConfirm | null | Promise<CloseConfirm | null>;
  /** The person closed the tab, and no other open tab holds the same thing: what it holds outside the screen is let go. Null: nothing. */
  onClosed: ((data: D) => void) | null;
}

interface TabCommon {
  /** Unique among the tabs; a readable tab's is the `idOf` of its data. */
  key: string;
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
