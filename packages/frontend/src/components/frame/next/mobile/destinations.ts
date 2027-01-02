import { matchPath } from 'react-router-dom';
import { isGlobalPagePath } from '../../../../paths';
import type { IconName } from '../../../ui/Icon';
import type { NextTab, TabKindName } from '../tabs/tabTypes';
import { MENU_SHEET, type MobileLayers } from './mobileLayers';

export type Destination = 'threads' | 'actions' | 'newThread' | 'projects' | 'menu';

/** The five places of the bottom menu, in order. */
export const DESTINATIONS: readonly { id: Destination; icon: IconName; labelKey: string }[] = [
  { id: 'threads', icon: 'transcript', labelKey: 'frame.next.mobile.nav.threads' },
  { id: 'actions', icon: 'circle-check', labelKey: 'frame.next.mobile.nav.actions' },
  { id: 'newThread', icon: 'plus', labelKey: 'frame.next.mobile.nav.newThread' },
  { id: 'projects', icon: 'projects', labelKey: 'frame.next.mobile.nav.projects' },
  { id: 'menu', icon: 'menu', labelKey: 'frame.next.mobile.nav.menu' },
];

/** Where each kind of tab belongs; null: to none of the places. A new kind does not type-check until it says so here. */
const DESTINATION_OF_KIND: Record<TabKindName, Destination | null> = {
  thread: 'threads',
  chat: 'threads',
  actions: 'actions',
  'thread-actions': null,
  'automation-fires': null,
  'new-thread': 'newThread',
  automation: 'newThread',
  project: 'projects',
  'thread-archive': 'menu',
  file: null,
  'storage-file': null,
  diff: null,
  git: null,
  conversations: null,
  'new-chat': null,
  references: null,
  activity: null,
  workflow: null,
  files: null,
  terminal: null,
  browser: null,
};

/** The place that is chosen, from what is on screen: nothing is remembered besides. */
export function currentDestination(layers: MobileLayers, pathname: string, kind: TabKindName | null): Destination | null {
  if (layers.sheet === MENU_SHEET) return 'menu';
  if (layers.list) return 'threads';
  if (isGlobalPagePath(pathname)) return matchPath('/projects/*', pathname) ? 'projects' : 'menu';
  return kind === null ? null : DESTINATION_OF_KIND[kind];
}

/**
 * A tab a place of the bottom menu opens: a narrow screen draws no bar with "back" over it. There is one of each at most, so
 * they do not pile up without a way to close them (a project's tab is one of many, and has the bar).
 */
export const isMenuPlace = (tab: NextTab): boolean => tab.status === 'ok'
  && (tab.kind === 'new-thread' || (tab.kind === 'actions' && tab.data.threadId === undefined));

/**
 * Whether a narrow screen draws the bar with "back" over a tab. `ownBack`: what the tab shows has a "back" of its own (a
 * thread's heading, an item over its list).
 */
export const hasBackBar = (tab: NextTab, ownBack: boolean): boolean => !ownBack && !isMenuPlace(tab);

/**
 * Inside a conversation, and on one item to answer, the bottom menu gives its place to what is answered with. Without the
 * menu there is always a "‹" (`hasBackBar`, or the one of the content): an item counts only while it really covers its
 * list, and not by what the history still says of it.
 */
export function hidesBottomMenu(layers: MobileLayers, pathname: string, kind: TabKindName | null, ownBack: boolean): boolean {
  if (layers.list || isGlobalPagePath(pathname)) return false;
  return kind === 'thread' || kind === 'chat' || (kind === 'actions' && ownBack);
}
