import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import { SIDEBAR_ITEMS } from './sidebarItems';

/** `onAddEnvironment` null: this device may not add one, and the row has no "+". */
export default function SidebarNav({ onAddEnvironment }: { onAddEnvironment: (() => void) | null }) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <nav className="next-sidebar-nav" aria-label={t('frame.next.nav.label')}>
      <ul>
        {SIDEBAR_ITEMS.map((item) => {
          const isCurrent = item.isCurrent(pathname);
          return (
            <li key={item.path} className="next-sidebar-nav-row">
              <button
                type="button"
                className={`next-sidebar-link row-hover${isCurrent ? ' row-selected' : ''}`}
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => navigate(item.path)}
              >
                <Icon name={item.icon} size={16} />
                <span>{t(item.labelKey)}</span>
              </button>
              {item.action === 'addEnvironment' && onAddEnvironment && (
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
