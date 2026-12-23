import { useTranslation } from 'react-i18next';
import { Icon } from '../../ui/Icon';
import { fileIconFor } from '../fileIconFor';
import type { PendingUpload } from './uploadBatch';

/** How far a file that is being sent has got, or that it waits its turn. */
export function UploadRowState({ percent }: { percent: number | null }) {
  const { t } = useTranslation('files');
  return <span className="tree-upload-state">{percent === null ? t('upload.waiting') : `${percent}%`}</span>;
}

interface PendingUploadRowsProps {
  pending: ReadonlyMap<string, PendingUpload>;
  folder: string;
  /** Entries already listed: those rows show their own progress. */
  existing: ReadonlyArray<{ path: string }> | undefined;
  depth: number;
}

/** The files on their way into `folder` that are not listed yet. */
export function PendingUploadRows({ pending, folder, existing, depth }: PendingUploadRowsProps) {
  const listed = new Set(existing?.map((node) => node.path));
  return <>
    {[...pending].filter(([path, upload]) => upload.folder === folder && !listed.has(path)).map(([path, { name, percent, isDone }]) => {
      const { icon, color } = fileIconFor(name);
      return (
        <div key={path} className="tree-upload-row" style={{ paddingLeft: 8 + depth * 16 }} data-drop-folder={folder}>
          <span className="tree-upload-chevron" />
          <Icon name={icon} size={14} style={{ color }} />
          <span className="tree-upload-name">{name}</span>
          {!isDone && <UploadRowState percent={percent} />}
        </div>
      );
    })}
  </>;
}
