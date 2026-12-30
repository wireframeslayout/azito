import { useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { retryServersFetch } from '../../../../lib/serversFetch';
import { ServersUnavailableNotice } from '../../../files/ServersUnavailableNotice';
import ReadScopeGate from '../../../ReadScopeGate';
import { usePlaceProblem } from '../../../threads/PlaceProblem';
import { ThreadContext } from '../../../threads/threadChatContext';
import { Button, LoadingState, Notice } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import { gitTabId } from './gitTabIds';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';
import GitPlaceHead from './GitPlaceHead';
import { isWebUrl } from './gitOverview';
import GitSections, { type DiffRequest } from './GitSections';
import { moveTab } from './moveTab';
import { useGitOverview } from './useGitOverview';
import { useGitPlace } from './useGitPlace';
import './gitTab.css';

type GitProps = TabBodyProps<TabData['git']>;

export default function GitTab(props: GitProps) {
  return (
    <ReadScopeGate>
      <Git {...props} />
    </ReadScopeGate>
  );
}

function Git({ data, isVisible, open, setData, replace }: GitProps) {
  const { t } = useTranslation('workspace');
  const { t: tc } = useTranslation('common');
  const threadContext = useContext(ThreadContext);
  if (!threadContext) throw new Error('A git tab outside a thread');
  const { threadId } = data;
  const { place, context, isSettled, choose } = useGitPlace(threadContext.thread, data, async (next) => () => {
    moveTab('git', gitTabId, { data, setData, replace }, threadId,
      { threadId, projectId: next.projectId, serverName: next.serverName, path: next.root, outside: next.outside });
  });
  const { serversLoaded, serversError, refresh } = useServerStatuses();
  const serverPathApi = useServerPathApi();
  const [retrying, setRetrying] = useState(false);
  const folder = useRef<HTMLDivElement>(null);
  const pressed = usePressedTarget();
  const problem = usePlaceProblem(place, context, true);
  const api = isSettled ? serverPathApi(data.serverName!) : null;
  const overview = useGitOverview(
    isSettled && !problem && api ? { threadId, projectId: data.projectId!, serverName: data.serverName!, path: data.path!, api } : null,
    isVisible,
  );
  const shown = isSettled && !problem ? overview.data : null;

  const openDiff = ({ file, commit }: DiffRequest) => {
    const { projectId, serverName, path, outside } = data;
    // An untracked file is in the diff of the uncommitted changes only.
    const baseBranch = file?.untracked ? undefined : shown!.base ?? undefined;
    const next: TabData['diff'] = {
      threadId, projectId, serverName, path, outside, baseBranch, commit,
      file: file?.file,
      // A tab that is already open goes to the file again, and reads what is there now.
      fileRequest: file ? Date.now() : undefined,
    };
    open('diff', next);
  };
  const pull = shown?.pull.kind === 'found' ? shown.pull.pull : null;

  const actions = isSettled && !problem && (
    <>
      <button type="button" className="icon-btn git-reload" aria-label={t('threadGit.reload')} title={t('threadGit.reload')} aria-busy={overview.reading} onClick={overview.reload}>
        <Icon name="refresh" size={16} />
      </button>
      <Button size="sm" disabled={!shown} onClick={() => openDiff({})}>{t('threadGit.showDiff')}</Button>
      {pull && isWebUrl(pull.htmlUrl) && (
        <a key={pull.number} className="btn btn-sm git-pull-link" href={pull.htmlUrl} target="_blank" rel="noopener noreferrer">
          {t('threadGit.openPull')}
          <Icon name="external-link" size={14} />
        </a>
      )}
    </>
  );

  const body = () => {
    if (!serversLoaded && serversError) {
      return (
        <ServersUnavailableNotice
          message={t('threadFiles.serversUnavailable', { reason: serversError })}
          retryLabel={tc('actions.retry')}
          retryingLabel={tc('actions.retrying')}
          onRetry={() => { void retryServersFetch(refresh, setRetrying); }}
          retrying={retrying}
        />
      );
    }
    if (problem) return problem;
    if (!isSettled) return <LoadingState />;
    return (
      <>
        {overview.error && (
          <Notice
            tone="danger"
            role="alert"
            sub={overview.error.error}
            style={{ margin: 'var(--space-2)' }}
            action={(
              <span className="git-notice-actions">
                <Button size="sm" onClick={overview.reload}>{t('threadFiles.retry')}</Button>
                <Button size="sm" onClick={() => folder.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()}>{t('threadFiles.chooseAgain')}</Button>
              </span>
            )}
          >
            {t('threadGit.loadFailed')}
          </Notice>
        )}
        {shown ? <GitSections overview={shown} onOpenDiff={openDiff} /> : !overview.error && <LoadingState />}
      </>
    );
  };

  return (
    <div className="git-tab" {...pressed}>
      <GitPlaceHead place={place} context={context} onChange={choose} actions={actions} folderRef={folder} />
      <div className="git-body">{body()}</div>
    </div>
  );
}
