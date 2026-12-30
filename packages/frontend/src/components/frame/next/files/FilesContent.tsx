import { useTranslation } from 'react-i18next';
import FileTabContent from '../../../files/FileTabContent';
import StorageFilePreview from '../../../StorageFilePreview';
import { Button, EmptyState, Notice } from '../../../ui';
import type { TabData } from '../tabs/tabTypes';
import type { FilesSelection } from './useFilesSelection';

/** The chosen file, or what to do to have one. */
export default function FilesContent({ data, selection }: { data: TabData['files']; selection: FilesSelection }) {
  const { t } = useTranslation('workspace');
  const { source, place, path, storageKey, storageName } = data;
  const { gone, renamed, line, setEditorDirty, close, openRenamed } = selection;

  const file = source === 'storage'
    ? place && storageKey !== undefined && storageName !== undefined && (
      // By the name too: a renamed file keeps its key, and an edit that was given up must not stay in the editor.
      <StorageFilePreview key={`${place.projectId}:${storageKey}:${storageName}`} projectId={place.projectId} filename={storageKey} originalName={storageName} onDirtyChange={setEditorDirty} />
    )
    : place?.serverName !== undefined && path !== undefined && (
      <FileTabContent
        key={`${place.serverName}:${path}:${place.projectId}`}
        tabId={`file:${place.serverName}:${path}`}
        serverName={place.serverName}
        filePath={path}
        projectId={place.projectId}
        line={line}
        onClose={() => void close()}
        onDirtyChange={setEditorDirty}
      />
    );

  if (!file) {
    return <EmptyState title={gone === undefined ? t('threadFiles.empty') : t('threadFiles.gone')} description={gone} />;
  }
  return (
    <>
      {gone !== undefined && <Notice tone="warning" role="alert" style={{ margin: 'var(--space-2)', flexShrink: 0 }}>{t('threadFiles.goneEditing')}</Notice>}
      {renamed && (
        <Notice
          tone="warning"
          role="alert"
          style={{ margin: 'var(--space-2)', flexShrink: 0 }}
          action={<Button size="sm" onClick={() => void openRenamed()}>{t('threadFiles.openRenamed')}</Button>}
        >
          {t('threadFiles.renamed', { name: 'path' in renamed ? renamed.path.split(/[\\/]/).pop() : renamed.storageName })}
        </Notice>
      )}
      <div className="files-file">{file}</div>
    </>
  );
}
