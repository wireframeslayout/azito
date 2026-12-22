import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatSizeCompact } from '../../utils/formatSize';
import { formatDateTime, kindWithExtension } from '../storage/entryText';
import { fileIconFor } from '../files/fileIconFor';
import { Icon } from '../ui/Icon';
import { ResponsiveDialog } from '../ui';
import type { FileStat, InfoDetail, ViewerFile } from './viewerTypes';

interface Props { file: ViewerFile; details: InfoDetail[]; mobile: boolean; onClose: () => void }

export function FileInfoDialog({ file, details, mobile, onClose }: Props) {
  const { t, i18n } = useTranslation('files');
  const { t: storageT } = useTranslation('storage');
  const [stat, setStat] = useState<FileStat | 'loading' | 'error'>('loading');
  const load = file.stat;
  useEffect(() => {
    let active = true;
    load().then((value) => { if (active) setStat(value); }, () => { if (active) setStat('error'); });
    return () => { active = false; };
    // Asked once per opening: the file object is new on every render of the viewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const icon = fileIconFor(file.name);
  const known = typeof stat === 'object' ? stat : {};
  const pending = stat === 'loading' ? t('viewer.info.loading') : t('viewer.info.unknown');
  const rows: InfoDetail[] = [
    { label: t('viewer.info.location'), value: file.location },
    { label: t('viewer.info.kind'), value: kindWithExtension({ name: file.name, path: file.name, type: 'file' }, storageT) },
    { label: t('viewer.info.size'), value: known.size === undefined ? pending : t('viewer.info.sizeValue', { size: formatSizeCompact(known.size), bytes: known.size.toLocaleString(i18n.language) }) },
    // Not every listing reports a time (a server's file list does not): no row rather than "unknown".
    ...(known.modified ? [{ label: t('viewer.info.modified'), value: formatDateTime(known.modified, i18n.language) }] : []),
    ...details,
  ];
  return (
    <ResponsiveDialog mobile={mobile} title={t('viewer.info.title')} onClose={onClose} maxWidth={360}>
      <div className="storage-info-name"><span style={{ color: icon.color, display: 'inline-flex' }}><Icon name={icon.icon} size={16} /></span><span>{file.name}</span></div>
      <dl className="storage-info">
        {rows.map((row) => <div className="storage-info-row" key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
      </dl>
    </ResponsiveDialog>
  );
}
