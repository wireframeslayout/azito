import { matchPath } from 'react-router-dom';
import { isGlobalPagePath } from '../../../../paths';
import type { IconName } from '../../../ui/Icon';
import type { TabKindName } from '../tabs/tabTypes';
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
