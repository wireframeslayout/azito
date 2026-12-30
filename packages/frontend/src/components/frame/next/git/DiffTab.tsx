import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import { fileDisplayName, fileTabPath, joinRelative } from '../../../../lib/serverPath';
import { DiffViewer } from '../../../diff';
import ReadScopeGate from '../../../ReadScopeGate';
import { usePlaceProblem } from '../../../threads/PlaceProblem';
import { ThreadContext } from '../../../threads/threadChatContext';
import type { ThreadDetail } from '../../../threads/threadTypes';
import { Button, LoadingState, Notice } from '../../../ui';
import { diffTabId } from './gitTabIds';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';
import GitPlaceHead from './GitPlaceHead';
import { readMergeBase } from './gitOverview';
import { moveTab } from './moveTab';
import { useGitPlace } from './useGitPlace';
import { useServersNotice } from './useServersNotice';
import './gitTab.css';

type DiffProps = TabBodyProps<TabData['diff']>;

/** The diff of a folder. Inside a thread, one opened from there also says and changes which folder. */
export default function DiffTab(props: DiffProps) {
  const context = useContext(ThreadContext);
  const { threadId } = props.data;
  if (!context || threadId === undefined) return <Viewer {...props} />;
  return (
    <ReadScopeGate>
      <ThreadDiff {...props} thread={context.thread} threadId={threadId} />
    </ReadScopeGate>
  );
}

function Viewer({ data, open }: DiffProps) {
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
      initialFile={data.file}
      fileRequest={data.fileRequest}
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
      baseBranch: base ?? undefined, commit: undefined, file: undefined, fileRequest: undefined,
    });
  });
  const problem = usePlaceProblem(place, context, true);
  const serversNotice = useServersNotice();
  const body = () => {
    if (problem) return problem;
    if (failure !== null) {
      return (
        <Notice tone="danger" role="alert" sub={failure} style={{ margin: 'var(--space-2)' }} action={<Button size="sm" onClick={retry}>{t('threadFiles.retry')}</Button>}>
          {t('threadGit.loadFailed')}
        </Notice>
      );
    }
    if (isSettled) return <Viewer {...props} />;
    // A chosen place waits for the list of servers: its paths are read by the server's OS.
    return serversNotice ?? <LoadingState />;
  };
  return (
    <div className="git-tab">
      <GitPlaceHead place={place} context={context} onChange={choose} />
      <div className="git-diff">{body()}</div>
    </div>
  );
}
