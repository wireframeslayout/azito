import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerPathApi } from '../../hooks/useServerPath';
import { useServerStatuses } from '../../hooks/useServerStatuses';
import { isFileTabSettled } from '../../lib/fileTabMigration';
import { fileTabServersView, retryServersFetch } from '../../lib/serversFetch';
import { Button, LoadingState, Notice } from '../ui';
import { FilePreviewPanel } from './FilePreviewPanel';
import { ServersUnavailableNotice } from './ServersUnavailableNotice';

interface FileTabContentProps {
  tabId: string;
  serverName: string;
  filePath: string;
  projectId?: number;
  line?: number;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

/** What a file tab shows: the file, or why it cannot be shown yet (or any more). */
export default function FileTabContent({ tabId, serverName, filePath, projectId, line, onClose, onDirtyChange }: FileTabContentProps) {
  const { t } = useTranslation('files');
  const { t: tc } = useTranslation('common');
  const serverPathApi = useServerPathApi();
  const { servers, serversLoaded, serversError, refresh } = useServerStatuses();
  const [retrying, setRetrying] = useState(false);
  // A saved file tab whose server is gone: not listed, and not a merged server's old name either (that one is renamed).
  const serverGone = serversLoaded && !servers.some((s) => s.name === serverName || (s.aliases ?? []).includes(serverName));
  const view = fileTabServersView({
    serversLoaded,
    serversError,
    settled: isFileTabSettled({ id: tabId, serverName, filePath }, serverPathApi(serverName)),
    serverGone,
  });

  if (view === 'server-gone') {
    return (
      <div style={{ padding: 16 }}>
        <Notice tone="warning" action={<Button variant="default" size="sm" onClick={onClose}>{t('explorer.closeTab')}</Button>}>
          {t('explorer.serverMissing', { server: serverName })}
        </Notice>
      </div>
    );
  }
  // A restored tab can still be re-keyed (server renamed, path normalized) once this page load has the server list;
  // an editor mounted now would be rebuilt then and lose its unsaved content.
  if (view === 'servers-unavailable') {
    return (
      <ServersUnavailableNotice
        message={t('explorer.serversUnavailable', { reason: serversError })}
        retryLabel={tc('actions.retry')}
        retryingLabel={tc('actions.retrying')}
        // A failure stays in `serversError` (the provider sets it) and is shown here; the 30 s poll keeps retrying too.
        onRetry={() => { void retryServersFetch(refresh, setRetrying); }}
        retrying={retrying}
      />
    );
  }
  if (view === 'loading') return <LoadingState />;
  return (
    <FilePreviewPanel
      serverName={serverName}
      filePath={filePath}
      projectId={projectId}
      initialLine={line}
      onDirtyChange={onDirtyChange}
    />
  );
}
