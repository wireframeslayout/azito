import { useTranslation } from 'react-i18next';
import { Icon, type IconName } from '../ui/Icon';
import { Badge } from '../ui/Badge';
import { MenuButton } from '../ui/MenuButton';
import type { ContextMenuItem } from '../ContextMenu';
import { useIsMobile } from '../../hooks/useIsMobile';

export interface FileAddActions {
  createFile: () => void;
  createFolder: () => void;
  uploadFiles: () => void;
  uploadFolder: () => void;
  /** A phone's photos and videos. */
  uploadMedia: () => void;
}

interface FileSidebarHeaderProps {
  /** The "add" button; absent where nothing can be added (no project, the search view). */
  onAdd?: (action: keyof FileAddActions) => void;
  onSearch: () => void;
  onDiff: () => void;
  onRefresh: () => void;
  searchActive: boolean;
  serverName?: string;
  serverCount: number;
  allServerNames?: string[];
  onSelectServer?: (name: string) => void;
}

export function FileSidebarHeader({
  onSearch,
  onDiff,
  onRefresh,
  searchActive,
  serverName,
  serverCount,
  allServerNames,
  onSelectServer,
  onAdd,
}: FileSidebarHeaderProps) {
  const { t } = useTranslation('files');
  const { t: tw } = useTranslation('workspace');

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '8px 12px',
        flexShrink: 0,
      }}
    >
      <span
        style={{
          flex: 1,
          fontSize: 'var(--font-xs)',
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          color: 'var(--text-dim)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {t('sidebar.title')}
        {serverCount > 1 && serverName && (
          <Badge
            tone="neutral"
            style={{
              fontSize: 'var(--font-xxs)',
              padding: '0 5px',
              textTransform: 'none',
              letterSpacing: 0,
              cursor: allServerNames && allServerNames.length > 1 ? 'pointer' : undefined,
            }}
          >
            {allServerNames && allServerNames.length > 1 ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!allServerNames || !onSelectServer) return;
                  const idx = allServerNames.indexOf(serverName);
                  const next = allServerNames[(idx + 1) % allServerNames.length];
                  onSelectServer(next);
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'inherit',
                  font: 'inherit',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {serverName} ↻
              </button>
            ) : serverName}
          </Badge>
        )}
      </span>
      {onAdd && <AddMenu onAdd={onAdd} />}
      <button
        type="button"
        onClick={onSearch}
        title={searchActive ? tw('sidebar.fileTree') : tw('sidebar.searchFiles')}
        aria-pressed={searchActive}
        className="icon-btn"
        style={{
          border: 'none',
          color: searchActive ? 'var(--accent)' : 'var(--text-dim)',
          cursor: 'pointer',
          padding: '2px 6px',
        }}
      >
        <Icon name="search" size={14} />
      </button>
      <button
        type="button"
        onClick={onDiff}
        title={tw('sidebar.gitDiff')}
        className="icon-btn"
        style={{
          border: 'none',
          color: 'var(--text-dim)',
          cursor: 'pointer',
          padding: '2px 6px',
        }}
      >
        <Icon name="git-commit" size={14} />
      </button>
      <button
        type="button"
        onClick={onRefresh}
        title={t('explorer.refresh')}
        className="icon-btn"
        style={{
          border: 'none',
          color: 'var(--text-dim)',
          cursor: 'pointer',
          padding: '2px 6px',
        }}
      >
        <Icon name="refresh" size={14} />
      </button>
    </div>
  );
}

/** New entries and uploads, into the top folder. A phone gets a sheet, with its photos instead of a folder dialog. */
function AddMenu({ onAdd }: { onAdd: (action: keyof FileAddActions) => void }) {
  const { t } = useTranslation('files');
  const mobile = useIsMobile();
  const item = (action: keyof FileAddActions, label: string, icon: IconName): ContextMenuItem => ({ label, icon: <Icon name={icon} size={14} />, onClick: () => onAdd(action) });
  const create = [item('createFile', t('explorer.newFile'), 'file-plus'), item('createFolder', t('explorer.newFolder'), 'folder-plus')];
  const items: ContextMenuItem[] = mobile
    ? [...create, item('uploadFiles', t('upload.files'), 'upload'), item('uploadMedia', t('upload.media'), 'image')]
    : [...create, { separator: true, label: '', onClick: () => {} }, item('uploadFiles', t('upload.filesDialog'), 'upload'), item('uploadFolder', t('upload.folderDialog'), 'folder-open')];
  return (
    <MenuButton label={t('upload.add')} items={items} asSheet={mobile} className="icon-btn file-add-btn">
      <Icon name="plus" size={14} />
    </MenuButton>
  );
}
