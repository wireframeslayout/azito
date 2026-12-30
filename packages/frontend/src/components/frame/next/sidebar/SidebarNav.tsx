import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import { useOptionalActionStore } from '../../../actions/useWaitingItems';
import { useOpenActions } from '../useOpenActions';
import { useOpenNewThread } from '../useOpenNewThread';
import ActionsCount from './ActionsCount';
import { SIDEBAR_ITEMS, type SidebarCommand, type SidebarItem } from './sidebarItems';

interface SidebarNavProps {
  /** Null: this device may not add one, and the row has no "+". */
  onAddEnvironment: (() => void) | null;
  /** Runs what a row opens, where something has to be put away first. */
  through?: (open: () => void) => void;
  /** Only these rows. */
  items?: readonly SidebarItem[];
}

export default function SidebarNav({ onAddEnvironment, through = (open) => open(), items: rows = SIDEBAR_ITEMS }: SidebarNavProps) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const openActions = useOpenActions();
  const openNewThread = useOpenNewThread();
  const actionStore = useOptionalActionStore();
  const readOnly = useIsReadOnly();
  const commands: Record<SidebarCommand['command'], () => void> = {
    newThread: () => openNewThread({}),
    actions: () => openActions({}),
  };
  // A `read` device makes nothing: it has no row for it.
  const items = rows.filter((item) => !(readOnly && 'command' in item && item.command === 'newThread'));

  return (
    <nav className="next-sidebar-nav" aria-label={t('frame.next.nav.label')}>
      <ul>
        {items.map((item) => {
          const isCurrent = 'path' in item && item.isCurrent(pathname);
          return (
            <li key={item.labelKey} className="next-sidebar-nav-row">
              <button
                type="button"
                className={`next-sidebar-link row-hover${isCurrent ? ' row-selected' : ''}`}
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => through('path' in item ? () => navigate(item.path) : commands[item.command])}
              >
                <Icon name={item.icon} size={16} />
                <span>{t(item.labelKey)}</span>
                {'command' in item && item.command === 'actions' && actionStore && !readOnly && <ActionsCount store={actionStore} />}
              </button>
              {'action' in item && item.action === 'addEnvironment' && onAddEnvironment && (
                <IconButton type="button" title={t('frame.next.addEnvironment')} aria-label={t('frame.next.addEnvironment')} onClick={onAddEnvironment}>
                  <Icon name="plus" size={16} />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
