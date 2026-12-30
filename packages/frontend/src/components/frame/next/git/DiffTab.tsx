import { useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import { fileDisplayName, fileTabPath, joinRelative } from '../../../../lib/serverPath';
import { DiffViewer } from '../../../diff';
import ReadScopeGate from '../../../ReadScopeGate';
import { usePlaceProblem } from '../../../threads/PlaceProblem';
import { ThreadContext } from '../../../threads/threadChatContext';
import type { ThreadDetail } from '../../../threads/threadTypes';
import { Button, LoadingState, Notice } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import { diffTabId } from './gitTabIds';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';
import GitPlaceHead from './GitPlaceHead';
import { isWorktreePlace, readMergeBase } from './gitOverview';
import { moveTab } from './moveTab';
import { useGitPlace } from './useGitPlace';
import { useServersNotice } from './useServersNotice';
import './gitTab.css';

type DiffProps = TabBodyProps<TabData['diff']>;

/** The diff of a folder. Inside a thread, one opened from there also says and changes which folder. */
export default function DiffTab(props: DiffProps) {
  const context = useContext(ThreadContext);
  const { threadId } = props.data;
  return (
    <ReadScopeGate>
      {!context || threadId === undefined ? <Viewer {...props} /> : <ThreadDiff {...props} thread={context.thread} threadId={threadId} />}
    </ReadScopeGate>
  );
}

/** What a diff opened inside a thread adds. */
interface InThread {
  worktree: boolean;
  reload: number;
  onGone: () => void;
}

function Viewer({ data, open, inThread }: DiffProps & { inThread?: InThread }) {
  const serverPathApi = useServerPathApi();
  // Only a tab of a thread is without a folder, and it is drawn with its head until it has one.
  const serverName = data.serverName!;
  const root = data.path!;
  return (
    <DiffViewer
      // What was read of one folder is never shown for another.
      key={[serverName, root, data.baseBranch, data.commit].join('\n')}
      serverName={serverName}
      path={root}
      baseBranch={data.baseBranch}
      commit={data.commit}
      initialFile={data.request?.file}
      fileRequest={data.request?.at}
      reloadRequest={inThread?.reload}
      untracked={inThread && true}
      worktree={inThread?.worktree}
      onWorktreeGone={inThread?.onGone}
      onOpenFile={(relativePath) => {
        const api = serverPathApi(serverName);
        if (!api) return; // the server's OS is not known yet
        const path = fileTabPath(api, joinRelative(api, root, relativePath));
        open('file', { serverName, path, projectId: data.projectId }, fileDisplayName(api, path));
      }}
    />
  );
}

function ThreadDiff({ thread, threadId, ...props }: DiffProps & { thread: ThreadDetail; threadId: number }) {
  const { t } = useTranslation('workspace');
  const serverPathApi = useServerPathApi();
  const { data } = props;
  const { place, context, isSettled, failure, retry, choose } = useGitPlace(thread, data, async (next) => {
    const { projectId, serverName, root, outside } = next;
    const { base } = await readMergeBase(threadId, projectId, serverName, root, serverPathApi(serverName)!);
    // A commit and a file are of the place that is left.
    return () => moveTab('diff', diffTabId, props, threadId, {
      threadId, projectId, serverName, path: root, outside,
      baseBranch: base ?? undefined, commit: undefined, request: undefined,
    });
  });
  const problem = usePlaceProblem(place, context, true);
  const serversNotice = useServersNotice();
  const [reload, setReload] = useState(0);
  const [goneAt, setGoneAt] = useState<string | null>(null);
  const folder = useRef<HTMLDivElement>(null);
  const at = [data.serverName, data.path].join('\n');
  const isGone = goneAt === at;
  // What is found while the tab is not seen is read once it is.
  const seen = useRef(false);
  if (props.isVisible) seen.current = true;
  const readAgain = () => {
    setGoneAt(null);
    setReload((n) => n + 1);
  };
  const body = () => {
    if (problem) return problem;
    if (isSettled && isGone) {
      return (
        <Notice
          tone="danger"
          role="alert"
          style={{ margin: 'var(--space-2)' }}
          action={(
            <span className="git-notice-actions">
              <Button size="sm" onClick={readAgain}>{t('threadFiles.retry')}</Button>
              <Button size="sm" onClick={() => folder.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()}>{t('threadFiles.chooseAgain')}</Button>
            </span>
          )}
        >
          {t('threadGit.gone')}
        </Notice>
      );
    }
    if (failure !== null) {
      return (
        <Notice tone="danger" role="alert" sub={failure} style={{ margin: 'var(--space-2)' }} action={<Button size="sm" onClick={retry}>{t('threadFiles.retry')}</Button>}>
          {t('threadGit.loadFailed')}
        </Notice>
      );
    }
    const api = isSettled && seen.current ? serverPathApi(data.serverName!) : null;
    if (api) {
      const worktree = isWorktreePlace(context.server, data.path!, api);
      return <Viewer {...props} inThread={{ worktree, reload, onGone: () => setGoneAt(at) }} />;
    }
    // A place waits for the list of servers: its paths are read by the server's OS.
    return serversNotice ?? <LoadingState />;
  };
  return (
    <div className="git-tab">
      <GitPlaceHead
        place={place}
        context={context}
        onChange={choose}
        folderRef={folder}
        actions={isSettled && !problem && (
          <button type="button" className="icon-btn git-reload" aria-label={t('threadGit.reload')} title={t('threadGit.reload')} onClick={readAgain}>
            <Icon name="refresh" size={16} />
          </button>
        )}
      />
      <div className="git-diff">{body()}</div>
    </div>
  );
}
