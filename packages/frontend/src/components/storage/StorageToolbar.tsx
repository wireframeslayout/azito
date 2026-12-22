import { useTranslation } from 'react-i18next';
import { MenuButton, ToolbarButton } from '../ui';
import { Icon } from '../ui/Icon';
import { sortMenuItems, uploadMenuItems, type StorageFolderActions } from './storageMenuItems';
import type { StorageSort } from './storageList';

interface StorageToolbarProps {
  actions: StorageFolderActions;
  sort: StorageSort;
  onSortChange: (sort: StorageSort) => void;
  busy: boolean;
  mobile: boolean;
}

export function StorageToolbar({ actions, sort, onSortChange, busy, mobile }: StorageToolbarProps) {
  const { t } = useTranslation('storage');
  const sortLabel = t('sort.label', { key: t(`sort.${sort.key}`), direction: t(`sort.${sort.direction}`) });
  return (
    <div className="storage-toolbar" role="group" aria-label={t('toolbar.label')}>
      <ToolbarButton icon="folder-plus" label={t('menu.newFolder')} disabled={busy} onClick={actions.createFolder} />
      <ToolbarButton icon="file-plus" label={t('menu.newFile')} disabled={busy} onClick={actions.createFile} />
      <MenuButton className="icon-btn toolbar-btn" label={t('toolbar.upload')} disabled={busy} asSheet={mobile} items={uploadMenuItems(actions, t)}><Icon name="upload" size={16} /></MenuButton>
      <ToolbarButton icon="refresh" label={t('menu.refresh')} disabled={busy} onClick={actions.refresh} />
      <span className="storage-toolbar-gap" />
      <MenuButton className="icon-btn toolbar-text-btn" label={sortLabel} asSheet={mobile} items={sortMenuItems(sort, onSortChange, t)}>
        <Icon name="chevrons-up-down" size={14} />{t(`sort.${sort.key}`)}
      </MenuButton>
    </div>
  );
}
