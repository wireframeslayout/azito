import type { HTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { MenuButton } from '../ui/MenuButton';

/** Folders shown in full after the root; the ones before them go into the "…" menu. */
const TRAILING_CRUMBS = 2;

interface Crumb { name: string; path: string }

export interface NavigableBreadcrumbProps {
  /** Relative path; folders end with `/`, the root is `''`. */
  path: string;
  onNavigate: (path: string) => void;
  rootLabel: string;
  navigationLabel?: string;
  /** Opens the folded folders in a sheet instead of a menu. */
  mobile?: boolean;
  /** Extra attributes for the crumb of a folder, e.g. to make it a drop target. */
  crumbProps?: (path: string) => HTMLAttributes<HTMLButtonElement>;
}

function crumbsOf(path: string): Crumb[] {
  const names = path.split('/').filter(Boolean);
  return names.map((name, index) => ({ name, path: `${names.slice(0, index + 1).join('/')}/` }));
}

/** Where the list is, as buttons to every folder above it. A deep path keeps the root and the last folders; the middle folds into a menu. */
export function NavigableBreadcrumb({ path, onNavigate, rootLabel, navigationLabel, mobile = false, crumbProps }: NavigableBreadcrumbProps) {
  const { t } = useTranslation('files');
  const crumbs = crumbsOf(path);
  const folded = crumbs.slice(0, -TRAILING_CRUMBS);
  const shown = crumbs.slice(-TRAILING_CRUMBS);

  function renderCrumb(crumb: Crumb, isCurrent: boolean) {
    const { className, ...extra } = crumbProps?.(crumb.path) ?? {};
    return <button type="button" {...extra} className={['icon-btn breadcrumb-crumb', className].filter(Boolean).join(' ')}
      aria-current={isCurrent ? 'location' : undefined} title={crumb.name} onClick={() => onNavigate(crumb.path)}>{crumb.name}</button>;
  }

  return (
    <nav aria-label={navigationLabel} className="breadcrumb-nav literal-text">
      {renderCrumb({ name: rootLabel, path: '' }, crumbs.length === 0)}
      {folded.length > 0 && <>
        <BreadcrumbSeparator />
        <MenuButton className="icon-btn breadcrumb-crumb is-fold" label={t('breadcrumb.folded')} asSheet={mobile}
          items={folded.map((crumb) => ({ label: crumb.name, icon: <Icon name="files" size={16} />, onClick: () => onNavigate(crumb.path) }))}>
          <Icon name="more" size={14} />
        </MenuButton>
      </>}
      {shown.map((crumb, index) => <span key={crumb.path} className="breadcrumb-step">
        <BreadcrumbSeparator />
        {renderCrumb(crumb, index === shown.length - 1)}
      </span>)}
    </nav>
  );
}

function BreadcrumbSeparator() {
  return <span className="breadcrumb-separator" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>;
}
