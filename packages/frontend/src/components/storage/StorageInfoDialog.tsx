import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatSize, formatSizeCompact } from '../../utils/formatSize';
import type { FileEntry } from '../files/backend/FilesBackend';
import type { StorageFilesBackend, StorageStat } from '../files/backend/StorageFilesBackend';
import { Button, ResponsiveDialog } from '../ui';
import { formatDateTime, kindWithExtension } from './entryText';
import { EntryIcon } from './StorageEntryRow';
import { parentPath } from './storageList';

type FolderStat = { state: 'loading' } | { state: 'ready'; stat: StorageStat } | { state: 'error' };

interface StorageInfoDialogProps {
  entry: FileEntry;
  backend: StorageFilesBackend;
  rawPath: string;
  mobile: boolean;
  onClose: () => void;
}

export function StorageInfoDialog({ entry, backend, rawPath, mobile, onClose }: StorageInfoDialogProps) {
  const { t, i18n } = useTranslation('storage');
  const location = [t('list.root'), ...parentPath(entry.path).split('/').filter(Boolean)].join(' / ');
  return (
    <ResponsiveDialog mobile={mobile} title={t('info.title')} onClose={onClose} maxWidth={360}>
      <div className="storage-info-name"><EntryIcon entry={entry} rawPath={rawPath} /><span>{entry.name}</span></div>
      <dl className="storage-info">
        <InfoRow label={t('info.location')}>{location}</InfoRow>
        <InfoRow label={t('info.kind')}>{kindWithExtension(entry, t)}</InfoRow>
        {entry.type === 'directory'
          ? <InfoRow label={t('info.contents')}><FolderContents path={entry.path} backend={backend} /></InfoRow>
          : <InfoRow label={t('info.size')}>{entry.size === undefined ? t('info.unknown') : t('info.sizeValue', { size: formatSizeCompact(entry.size), bytes: entry.size.toLocaleString(i18n.language) })}</InfoRow>}
        {entry.type === 'file' && <InfoRow label={t('info.modified')}>{entry.lastModified ? formatDateTime(entry.lastModified, i18n.language) : t('info.unknown')}</InfoRow>}
      </dl>
    </ResponsiveDialog>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="storage-info-row"><dt>{label}</dt><dd>{children}</dd></div>;
}

function FolderContents({ path, backend }: { path: string; backend: StorageFilesBackend }) {
  const { t } = useTranslation('storage');
  const [result, setResult] = useState<FolderStat>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setResult({ state: 'loading' });
    backend.stat(path).then(
      (stat) => { if (active) setResult({ state: 'ready', stat }); },
      () => { if (active) setResult({ state: 'error' }); },
    );
    return () => { active = false; };
  }, [backend, path, attempt]);
  if (result.state === 'loading') return <span role="status">{t('info.counting')}</span>;
  if (result.state === 'error') return <span role="alert" className="storage-info-error">{t('info.countError')} <Button size="sm" type="button" onClick={() => setAttempt((value) => value + 1)}>{t('retry')}</Button></span>;
  const { count, totalSize, truncated } = result.stat;
  return <span role="status">{t(truncated ? 'info.contentsAtLeast' : 'info.contentsValue', { count, size: formatSize(totalSize) })}</span>;
}
