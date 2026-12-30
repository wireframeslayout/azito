import { useContext, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import ReadScopeGate from '../../../ReadScopeGate';
import { usePlaceProblem } from '../../../threads/PlaceProblem';
import { ThreadContext } from '../../../threads/threadChatContext';
import type { PlaceOwner } from '../../../threads/useThreadPlace';
import { Button, LoadingState, Notice } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import { threadTabScope } from '../../../threads/domIds';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { diffTabId, gitTabId } from './gitTabIds';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';
import GitPlaceHead from './GitPlaceHead';
import { isWebUrl, isWorktreePlace, WORKTREE_PROBLEMS } from './gitOverview';
import GitSections, { BranchFact, type DiffRequest } from './GitSections';
import { moveTab } from './moveTab';
import { useGitOverview } from './useGitOverview';
import { useGitPlace, type FolderPlace, type SavedPlace } from './useGitPlace';
import { useServersNotice } from './useServersNotice';
import './gitTab.css';

type GitProps = TabBodyProps<TabData['git']>;

export default function GitTab(props: GitProps) {
  return (
    <ReadScopeGate>
      <ThreadGit {...props} />
    </ReadScopeGate>
  );
}

function ThreadGit({ data, isVisible, open, setData, replace }: GitProps) {
  const context = useContext(ThreadContext);
  if (!context) throw new Error('A git tab outside a thread');
  const { threadId } = data;
  return (
    <GitView
      owner={{ kind: 'thread', thread: context.thread }}
      saved={data}
      isVisible={isVisible}
      onPlace={async (next) => () => {
        moveTab('git', gitTabId, { data, setData, replace }, threadId,
          { threadId, projectId: next.projectId, serverName: next.serverName, path: next.root, outside: next.outside });
      }}
      onOpenDiff={({ baseBranch, commit, request }) => {
        const { projectId, serverName, path, outside } = data;
        const next: TabData['diff'] = { threadId, projectId, serverName, path, outside, baseBranch, commit, request };
        open('diff', next);
        // The row that had the keyboard is put away with this tab.
        focusWhenUsable(() => document.getElementById(panelDomId(threadTabScope(threadId), diffTabId(next))));
      }}
    />
  );
}

/** What of a saved place a diff is opened of. */
export interface DiffOpening {
  baseBranch?: string;
  commit?: string;
  request: NonNullable<TabData['diff']['request']>;
  /** A working tree beside the project's working folder. */
  worktree: boolean;
}

interface GitViewProps {
  owner: PlaceOwner;
  saved: SavedPlace;
  isVisible: boolean;
  /** Asks what is needed of a new place, and answers with what keeps it. */
  onPlace: (place: FolderPlace) => Promise<() => void>;
  onOpenDiff: (diff: DiffOpening) => void;
  /** Added to the actions of a place that can be shown. */
  renderExtra?: () => ReactNode;
  /** Where a folder that is missing can be registered. */
  onSettings?: () => void;
}

/** The branch, pull request, changes and commits of a folder, of a thread or of a project. */
export function GitView({ owner, saved, isVisible, onPlace, onOpenDiff, renderExtra, onSettings }: GitViewProps) {
  const { t } = useTranslation('workspace');
  const { place, context, isSettled, choose } = useGitPlace(owner, saved, onPlace);
  const serverPathApi = useServerPathApi();
  const folder = useRef<HTMLDivElement>(null);
  const pressed = usePressedTarget();
  const problem = usePlaceProblem(place, context, true, onSettings);
  const serversNotice = useServersNotice();
  const api = isSettled ? serverPathApi(saved.serverName!) : null;
  const overview = useGitOverview(
    owner,
    isSettled && !problem && api ? { owner, projectId: saved.projectId!, serverName: saved.serverName!, path: saved.path!, api } : null,
    isVisible,
  );
  const treeProblem = WORKTREE_PROBLEMS[(overview.error as { code?: string } | null)?.code ?? ''];
  const shown = isSettled && !problem && !treeProblem ? overview.data : null;

  const openDiff = ({ file, commit }: DiffRequest) => {
    onOpenDiff({
      // An untracked file is in the diff of the uncommitted changes only.
      baseBranch: file?.untracked ? undefined : shown!.base ?? undefined,
      commit,
      // A tab that is already open reads what is there now, at the file asked for or none.
      request: { at: Date.now(), ...(file && { file: file.file, ...(file.untracked && { untracked: true }) }) },
      worktree: isWorktreePlace(context.server, saved.path!, api!),
    });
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
      {renderExtra?.()}
    </>
  );

  const body = () => {
    if (serversNotice) return serversNotice;
    if (problem) return problem;
    if (!isSettled) return <LoadingState />;
    return (
      <>
        {overview.error && (
          <Notice
            tone="danger"
            role="alert"
            sub={treeProblem ? undefined : overview.error.error}
            style={{ margin: 'var(--space-2)' }}
            action={(
              <span className="git-notice-actions">
                <Button size="sm" onClick={overview.reload}>{t('threadFiles.retry')}</Button>
                <Button size="sm" onClick={() => folder.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()}>{t('threadFiles.chooseAgain')}</Button>
              </span>
            )}
          >
            {t(treeProblem ?? 'threadGit.loadFailed')}
          </Notice>
        )}
        {shown && <GitSections overview={shown} onOpenDiff={openDiff} />}
        {!shown && !treeProblem && overview.branch && <dl className="git-facts"><BranchFact branch={overview.branch} /></dl>}
        {!shown && !overview.error && <LoadingState />}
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
