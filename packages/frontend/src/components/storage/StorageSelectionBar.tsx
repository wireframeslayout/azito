import { useTranslation } from 'react-i18next';
import type { FileEntry } from '../files/backend/FilesBackend';
import { Button, ToolbarButton } from '../ui';
import type { StorageEntryActions } from './storageMenuItems';

interface StorageSelectionBarProps {
  entries: FileEntry[];
  actions: Pick<StorageEntryActions, 'move' | 'download' | 'remove'>;
  busy: boolean;
  /** Clears the selection; on a phone it also leaves the select mode. */
  onClear: () => void;
}

/** What to do with several entries. It sits under the list, so it never moves the rows. */
export function StorageSelectionBar({ entries, actions, busy, onClear }: StorageSelectionBarProps) {
  const { t } = useTranslation('storage');
  const isOff = busy || entries.length === 0;
  return (
    <div className="storage-selection-bar" role="group" aria-label={t('selection.label')}>
      <span className="storage-selection-count">{t('selection.count', { count: entries.length })}</span>
      <Button size="sm" variant="ghost" type="button" disabled={isOff} onClick={() => actions.move(entries)}>{t('menu.move')}</Button>
      {entries.length > 0 && entries.every((entry) => entry.type === 'file') && <ToolbarButton icon="download" label={t('menu.download')} onClick={() => actions.download(entries)} />}
      <Button size="sm" variant="danger" type="button" disabled={isOff} onClick={() => actions.remove(entries)}>{t('menu.delete')}</Button>
      <ToolbarButton icon="close" label={t('menu.clearSelection')} onClick={onClear} />
    </div>
  );
}
