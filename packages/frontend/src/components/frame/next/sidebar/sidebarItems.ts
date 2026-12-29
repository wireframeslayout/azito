import { paths } from '../../../../paths';
import type { IconName } from '../../../ui/Icon';

export interface SidebarItem {
  labelKey: string;
  icon: IconName;
  path: string;
  isCurrent: (pathname: string) => boolean;
  /** A second button at the end of the row. */
  action?: 'addEnvironment';
}

const under = (base: string) => (pathname: string): boolean => pathname === base || pathname.startsWith(`${base}/`);

/** The destinations of the new screen's sidebar. Only those that have a screen are listed. */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  { labelKey: 'frame.next.nav.projects', icon: 'projects', path: paths.projects(), isCurrent: under(paths.projects()) },
  { labelKey: 'frame.next.nav.environments', icon: 'servers', path: paths.servers(), isCurrent: under(paths.servers()), action: 'addEnvironment' },
];
