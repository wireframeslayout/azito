import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import { OUTSIDE_REFUSAL_EVENT, type OutsideRefusal } from '../../../../lib/outsideRefusal';
import { fileTabPath } from '../../../../lib/serverPath';
import { retryServersFetch } from '../../../../lib/serversFetch';
import { ServersUnavailableNotice } from '../../../files/ServersUnavailableNotice';
import { storageRelativeKey } from '../../../files/storageKey';
import ReadScopeGate from '../../../ReadScopeGate';
import StoragePanel from '../../../StoragePanel';
import { PlaceFolder, PlaceProject } from '../../../threads/PlacePicker';
import { usePlaceProblem } from '../../../threads/PlaceProblem';
import { ThreadContext } from '../../../threads/threadChatContext';
import { useThreadPlace, type PlaceOwner, type ThreadPlace } from '../../../threads/useThreadPlace';
import { Button, LoadingState, Notice } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import { SegmentedToggle } from '../../../ui/SegmentedToggle';
import SidebarResizeHandle from '../sidebar/SidebarResizeHandle';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import type { FilesData, TabBodyProps, TabData } from '../tabs/tabTypes';
import { useContainerSize } from '../tabs/useContainerSize';
import FilesContent from './FilesContent';
import FolderList from './FolderList';
import { scopeOf, useFilesSelection, type Chosen, type FilesSelection } from './useFilesSelection';
import './filesTab.css';

/** Under this width of the tab, the list and the file take turns. */
const ONE_COLUMN_BELOW_PX = 560;
const LIST_WIDTH_PX = 280;
const LIST_MIN_PX = 200;
const CONTENT_MIN_PX = 320;

type FilesProps = TabBodyProps<TabData['files']>;

export default function FilesTab(props: FilesProps) {
  return (
    <ReadScopeGate>
      <ThreadFiles {...props} />
    </ReadScopeGate>
  );
}

function ThreadFiles({ data, open, setData, setDirty }: FilesProps) {
  const context = useContext(ThreadContext);
  if (!context) throw new Error('A files tab outside a thread');
  return <FilesView owner={{ kind: 'thread', thread: context.thread }} data={data} open={open} setData={setData} setDirty={setDirty} />;
}

const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);

/** What the hub last refused in this place for being outside the working folder. */
function useOutsideRefusal({ source, place, path }: FilesData): string | null {
  const [refusal, setRefusal] = useState<{ scope: string; reason: string } | null>(null);
  // Of this place and this file: another one that is chosen is not said to be refused.
  const scope = `${scopeOf({ source, place })}\n${path}`;
  useEffect(() => {
    if (source !== 'folder' || place?.serverName === undefined || place.root === undefined) return;
    const listen = (event: Event) => {
      const { detail } = event as CustomEvent<OutsideRefusal>;
      if (detail.serverName === place.serverName && (detail.path === path || isUnder(detail.path, place.root!))) setRefusal({ scope, reason: detail.reason });
    };
    window.addEventListener(OUTSIDE_REFUSAL_EVENT, listen);
    return () => window.removeEventListener(OUTSIDE_REFUSAL_EVENT, listen);
  }, [scope]);
  return refusal?.scope === scope ? refusal.reason : null;
}

function ListColumn({ data, context, selection, open, onOpen, onSettings, isSeen }: {
  data: FilesData;
  context: ThreadPlace;
  selection: FilesSelection;
  open: FilesProps['open'];
  onOpen: (scope: string, file: Chosen) => void;
  onSettings?: () => void;
  /** The list is read again each time this turns true again. */
  isSeen: boolean;
}) {
  const { t } = useTranslation('workspace');
  const { t: tc } = useTranslation('common');
  const { serversLoaded, serversError, refresh } = useServerStatuses();
  const serverPathApi = useServerPathApi();
  const [retrying, setRetrying] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const { place, source, path, storageKey } = data;
  const scope = scopeOf(data);
  const problem = usePlaceProblem(place, context, source === 'folder', onSettings);

  if (source === 'storage') {
    if (problem) return problem;
    const { projectId } = place!;
    return (
      <StoragePanel
        projectId={projectId}
        isSeen={isSeen}
        activeTabId={storageKey === undefined ? null : `storage-file:${projectId}:${storageKey}`}
        onFilePreview={(file) => onOpen(scope, { storageKey: storageRelativeKey(projectId, file.key), storageName: file.originalName })}
        onChange={(change) => selection.applyChange(scope, change)}
      />
    );
  }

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
  const { serverName, root, projectId } = place ?? {};
  return (
    <>
      {place && context.project === 'ok' && (
        <div ref={picker} className="files-place">
          <PlaceFolder place={place} context={context} onChange={(next) => void selection.changePlace(next)} />
        </div>
      )}
      {problem ?? (serverName === undefined || root === undefined ? <LoadingState /> : (
        <FolderList
          key={scope}
          isSeen={isSeen}
          projectId={projectId!}
          serverName={serverName}
          root={root}
          selectedPath={path ?? null}
          line={selection.line}
          onOpen={(chosen, line) => {
            // The server's OS is known once its list is drawn.
            onOpen(scope, { path: fileTabPath(serverPathApi(serverName)!, chosen), line });
          }}
          onChange={(change) => selection.applyChange(scope, change)}
          onOpenDiff={() => open('diff', { serverName, path: root, projectId })}
          onChooseAgain={() => picker.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()}
        />
      ))}
    </>
  );
}

type FilesViewProps<D extends FilesData> = Pick<TabBodyProps<D>, 'data' | 'setData' | 'setDirty'> & {
  owner: PlaceOwner;
  open: FilesProps['open'];
  /** Added at the end of the head, while the project is there. */
  headExtra?: ReactNode;
  /** Where a folder that is missing can be registered. */
  onSettings?: () => void;
};

/** The list of a folder or of the storage beside the chosen file, of a thread or of a project. */
export function FilesView<D extends FilesData>({ owner, data, open, setData, setDirty, headExtra, onSettings }: FilesViewProps<D>) {
  const { t } = useTranslation('workspace');
  const selection = useFilesSelection({ data, setData, setDirty });
  const place = useThreadPlace(owner, data.place, selection.resolvePlace);
  const pressed = usePressedTarget();
  const body = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const size = useContainerSize(body);
  const isNarrow = size !== null && size.width < ONE_COLUMN_BELOW_PX;
  const hasFile = data.source === 'storage' ? data.storageKey !== undefined : data.path !== undefined;
  // Which of the two a narrow tab shows is not kept: a tab that comes back shows the file it has.
  const [narrowShows, setNarrowShows] = useState<'list' | 'content'>(hasFile ? 'content' : 'list');
  const isListShown = isNarrow ? narrowShows === 'list' : !data.listHidden;
  const isContentShown = !isNarrow || narrowShows === 'content';

  const limit = size === null ? LIST_WIDTH_PX : Math.max(LIST_MIN_PX, size.width - CONTENT_MIN_PX);
  const [dragged, setDragged] = useState<number | null>(null);
  const savedWidth = data.listWidth ?? LIST_WIDTH_PX;
  const width = Math.min(dragged ?? savedWidth, limit);

  const reason = useOutsideRefusal(data);
  const workingDirectory = place.server?.workingDirectory;

  const openFile = (scope: string, file: Chosen) => {
    void selection.open(scope, file).then((opened) => {
      if (!opened) return;
      setNarrowShows('content');
      // The row that had the focus is put away with the list.
      if (isNarrow) focusWhenUsable(() => content.current);
    });
  };

  const toggleList = () => {
    if (isNarrow) setNarrowShows(isListShown ? 'content' : 'list');
    else setData({ ...data, listHidden: !data.listHidden });
  };

  return (
    <div className={isNarrow ? 'files-tab is-narrow' : 'files-tab'} {...pressed}>
      <div className="files-head">
        <button type="button" className="icon-btn files-toggle" aria-expanded={isListShown} aria-label={t(isListShown ? 'threadFiles.hideList' : 'threadFiles.showList')} title={t(isListShown ? 'threadFiles.hideList' : 'threadFiles.showList')} onClick={toggleList}>
          <Icon name={isListShown ? 'panel-left-close' : 'panel-left-open'} size={16} />
        </button>
        {!place.isProjectFixed && (
          <div className="files-project">
            <PlaceProject place={data.place} context={place} onChange={(next) => void selection.changePlace(next)} />
          </div>
        )}
        <SegmentedToggle
          ariaLabel={t('threadFiles.sourceLabel')}
          options={[{ value: 'folder', label: t('threadFiles.sourceFolder') }, { value: 'storage', label: t('threadFiles.sourceStorage') }]}
          value={data.source}
          onChange={(source) => {
            void selection.changeSource(source).then((changed) => { if (changed) setNarrowShows('list'); });
          }}
        />
        {headExtra && place.project === 'ok' && <div className="files-extra">{headExtra}</div>}
      </div>
      {reason !== null && (
        <Notice
          tone="warning"
          role="alert"
          sub={reason}
          style={{ margin: 'var(--space-2)', flexShrink: 0 }}
          action={workingDirectory && workingDirectory !== data.place?.root
            ? <Button size="sm" onClick={() => selection.keepAndList(workingDirectory)}>{t('threadFiles.toWorkingDirectory')}</Button>
            : undefined}
        >
          {t('threadFiles.outside')}
        </Notice>
      )}
      <div ref={body} className="files-body">
        <div ref={list} className={isListShown ? 'files-list' : 'files-list is-away'} inert={!isListShown} style={isNarrow ? undefined : { width }}>
          <ListColumn data={data} context={place} selection={selection} open={open} onOpen={openFile} onSettings={onSettings} isSeen={owner.kind === 'project' && owner.isVisible} />
          {!isNarrow && (
            <SidebarResizeHandle
              label={t('threadFiles.resizeList')}
              width={savedWidth}
              drawn={{ width, limit }}
              minWidth={LIST_MIN_PX}
              defaultWidth={LIST_WIDTH_PX}
              measure={() => ({ width: list.current!.getBoundingClientRect().width, limit })}
              onResize={setDragged}
              onCommit={(next) => {
                setDragged(null);
                setData({ ...data, listWidth: next });
              }}
            />
          )}
        </div>
        <div ref={content} tabIndex={-1} className={isContentShown ? 'files-content' : 'files-content is-away'} inert={!isContentShown}>
          <FilesContent data={data} selection={selection} />
        </div>
      </div>
    </div>
  );
}
