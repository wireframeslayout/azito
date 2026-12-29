import { paths } from '../../../../paths';
import type { IconName } from '../../../ui/Icon';

interface SidebarRow {
  labelKey: string;
  icon: IconName;
}

/** A row that goes to a page. */
export interface SidebarPage extends SidebarRow {
  path: string;
  isCurrent: (pathname: string) => boolean;
  /** A second button at the end of the row. */
  action?: 'addEnvironment';
}

/** A row that opens a tab: there is no page it stands for. */
export interface SidebarCommand extends SidebarRow {
  command: 'newThread' | 'actions';
}

export type SidebarItem = SidebarPage | SidebarCommand;

const under = (base: string) => (pathname: string): boolean => pathname === base || pathname.startsWith(`${base}/`);

/** The rows of the new screen's sidebar. Only those that have a screen are listed. */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  { labelKey: 'frame.next.nav.newThread', icon: 'plus', command: 'newThread' },
  { labelKey: 'frame.next.nav.actions', icon: 'circle-check', command: 'actions' },
  { labelKey: 'frame.next.nav.projects', icon: 'projects', path: paths.projects(), isCurrent: under(paths.projects()) },
  { labelKey: 'frame.next.nav.environments', icon: 'servers', path: paths.servers(), isCurrent: under(paths.servers()), action: 'addEnvironment' },
];
