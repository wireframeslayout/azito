import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerPath } from '../../../../hooks/useServerPath';
import FileExplorer from '../../../FileExplorer';
import type { FileChange } from '../../../files/fileChange';
import { FileSearchPanel } from '../../../files/FileSearchPanel';
import { FileSidebarHeader, type FileAddActions } from '../../../files/FileSidebarHeader';
import { PathBreadcrumb } from '../../../files/PathBreadcrumb';
import { Button, Notice } from '../../../ui';

interface FolderListProps {
  projectId: number;
  serverName: string;
  root: string;
  selectedPath: string | null;
  line?: number;
  onOpen: (path: string, line?: number) => void;
  onChange: (change: FileChange) => void;
  onOpenDiff: () => void;
  onChooseAgain: () => void;
  isSeen: boolean;
}

/** A hit of the search is marked by its path from the folder, written with `/`. */
function hitOf(root: string, path: string | null, line: number | undefined) {
  if (path === null || line === undefined || !path.startsWith(root)) return null;
  return { path: path.slice(root.length).replace(/^[\\/]/, '').replace(/\\/g, '/'), line };
}

/** The list of one folder of one server, with what the sidebar of the current screen does. */
export default function FolderList({ projectId, serverName, root, selectedPath, line, onOpen, onChange, onOpenDiff, onChooseAgain, isSeen }: FolderListProps) {
  const { t } = useTranslation('workspace');
  const pathApi = useServerPath(serverName);
  const [searching, setSearching] = useState(false);
  const [rootError, setRootError] = useState<string | null>(null);
  const refresh = useRef<(() => void) | null>(null);
  const actions = useRef<FileAddActions | null>(null);

  return (
    <>
      <FileSidebarHeader
        onAdd={searching ? undefined : (action) => actions.current?.[action]()}
        onSearch={() => setSearching((value) => !value)}
        onDiff={onOpenDiff}
        onRefresh={() => refresh.current?.()}
        searchActive={searching}
        serverCount={1}
      />
      {pathApi && <PathBreadcrumb path={root} separator={pathApi.sep} />}
      {rootError !== null && !searching && (
        <Notice
          tone="danger"
          role="alert"
          style={{ margin: 'var(--space-2)', flexShrink: 0 }}
          action={(
            <div className="files-notice-actions">
              <Button size="sm" onClick={() => refresh.current?.()}>{t('threadFiles.retry')}</Button>
              <Button size="sm" variant="ghost" onClick={onChooseAgain}>{t('threadFiles.chooseAgain')}</Button>
            </div>
          )}
        >
          {t('threadFiles.rootFailed')}
        </Notice>
      )}
      {searching ? (
        <FileSearchPanel
          serverName={serverName}
          projectId={projectId}
          root={root}
          activeHit={hitOf(root, selectedPath, line)}
          onOpenHit={onOpen}
          onClose={() => setSearching(false)}
        />
      ) : (
        <FileExplorer
          serverName={serverName}
          rootPath={root}
          isSeen={isSeen}
          projectId={projectId}
          selectedPath={selectedPath}
          onFileSelect={(_server, path) => onOpen(path)}
          onRefreshRef={(fn) => { refresh.current = fn; }}
          actionsRef={actions}
          onRenamed={(from, to, type) => onChange({ from, to, isFolder: type === 'directory' })}
          onDeleted={(path, type) => onChange({ from: path, to: null, isFolder: type === 'directory' })}
          onRootError={setRootError}
          focusableRows
        />
      )}
    </>
  );
}
