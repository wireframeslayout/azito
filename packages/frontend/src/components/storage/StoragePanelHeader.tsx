import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatSizeCompact } from '../../utils/formatSize';
import type { StorageUsage } from './useStorageUsage';

/** The title of the storage sidebar, with something small at its end. On a phone the sheet around it already has the title, so it is hidden there. */
export function StoragePanelHeader({ children }: { children?: ReactNode }) {
  const { t } = useTranslation('storage');
  return <div className="storage-header"><h2 className="storage-header-title">{t('list.root')}</h2>{children}</div>;
}

/** How much the project stores; "at least" when the server stopped counting. Nothing while it is being measured. */
export function StorageUsageText({ usage }: { usage: StorageUsage }) {
  const { t } = useTranslation('storage');
  if (usage.state === 'loading') return null;
  if (usage.state === 'error') return <span className="storage-usage" title={t('usage.error')} aria-label={t('usage.error')} role="img">—</span>;
  const size = formatSizeCompact(usage.stat.totalSize);
  return <span className="storage-usage" title={t('usage.label')}>{usage.stat.truncated ? t('usage.atLeast', { size }) : size}</span>;
}
