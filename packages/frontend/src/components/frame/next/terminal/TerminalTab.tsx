import { useContext, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAgentActivity } from '../../../../hooks/useAgentActivity';
import { ProjectTerminalLook } from '../../../../hooks/useTerminalLook';
import { useSplitPane } from '../../../../hooks/useSplitPane';
import { useWorkspaceTargets } from '../../../../hooks/useWorkspaceTargets';
import { retargetedTerminalRef, terminalTabId, type TerminalRef } from '../../../../lib/terminalRef';
import { terminalViewKey } from '../../../../lib/terminalViewKey';
import { watchTerminal } from '../../../../lib/watchedTerminals';
import { isAgentWindow } from '../../../../lib/windowViewMode';
import ReadScopeGate from '../../../ReadScopeGate';
import { TerminalContainer } from '../../../TerminalContainer';
import { Button, EmptyState, LoadingState } from '../../../ui';
import ExclusiveView from '../tabs/exclusiveView';
import { TabSwitcherContext } from '../tabs/tabSwitcherContext';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';
import { terminalRefOfData, terminalTabData } from './terminalTabData';
import { useTerminalWindow, type TerminalWindow } from './useTerminalWindow';

/**
 * The keyboard goes to a terminal only when the person is at it: the focus is in its tab's content, or on the tab itself.
 * What is being typed elsewhere (a chat beside it) never ends up in a shell.
 */
function isAtTab(element: HTMLElement): boolean {
  const panel = element.closest('.next-tab-panel')!;
  const active = document.activeElement;
  return panel.contains(active) || (!!active?.id && active.id === panel.getAttribute('aria-labelledby'));
}

type ShownProps = TabBodyProps<TabData['terminal']> & { terminalRef: TerminalRef; terminalWindow: TerminalWindow };

/** The terminal itself, in the one place that holds it. */
function Shown({ terminalRef, terminalWindow: { sessions, row, project, allTasks, refresh }, data, close, replace }: ShownProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const { entries } = useAgentActivity();
  const { onOpenTask } = useWorkspaceTargets();
  const splitPane = useSplitPane();
  const openTabList = useContext(TabSwitcherContext);
  const windowId = row?.id ?? (terminalRef.kind === 'windowId' ? terminalRef.windowId : undefined);
  const watchedId = terminalTabId(windowId === undefined ? terminalRef
    : { kind: 'windowId', serverName: terminalRef.serverName, windowId, pane: terminalRef.pane });

  useEffect(() => watchTerminal(watchedId, elementRef.current!), [watchedId]);

  // A tab is found by what it shows: another pane or window is another tab, put where this one was.
  const retarget = (next: TerminalRef) => {
    if (terminalTabId(next) !== terminalTabId(terminalRef)) replace('terminal', terminalTabData(next, data.projectId));
  };

  return (
    <div ref={elementRef} style={{ height: '100%' }}>
      {/* An unregistered window belongs to no project, whichever one was shown when its tab was opened. */}
      <ProjectTerminalLook projectId={row ? project?.id : undefined}>
        <TerminalContainer
          isVisible
          serverName={terminalRef.serverName}
          target=""
          terminalRef={terminalRef}
          sessions={sessions}
          project={project}
          allTasks={allTasks}
          projectId={project?.id}
          registeredWindow={windowId === undefined ? undefined : { id: windowId, taskId: row?.taskId }}
          isAgent={isAgentWindow(windowId ?? null, row?.windowType, entries.values())}
          takesFocus={isAtTab}
          onOpenTabSwitcher={openTabList}
          onSplitPane={(direction) => void splitPane(terminalRef.serverName, '', direction,
            terminalRef.kind === 'windowId' ? terminalRef.windowId : undefined,
            terminalRef.kind === 'ref' ? terminalRef.ref : undefined, terminalRef.pane)}
          onOpenTask={(taskId) => onOpenTask?.(taskId)}
          onWindowChanged={refresh}
          onDisconnect={refresh}
          onCloseTab={close}
          onRetargetPane={(pane) => retarget({ ...terminalRef, pane })}
          onRetargetTab={(serverName, newWindowId, listed) => retarget(retargetedTerminalRef(terminalTabId(terminalRef), serverName, newWindowId, listed))}
        />
      </ProjectTerminalLook>
    </div>
  );
}

function Unidentified({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('workspace');
  return (
    <div role="status">
      <EmptyState
        title={t('frame.next.terminal.unidentified')}
        description={t('frame.next.terminal.unidentifiedReason')}
        action={<Button onClick={onRetry}>{t('frame.next.terminal.retry')}</Button>}
      />
    </div>
  );
}

/** A terminal that is seen: it learns which window it is, then takes its turn at showing it. */
function Seen(props: TabBodyProps<TabData['terminal']>) {
  const { data, setTitle } = props;
  // The same object while it names the same pane: the container takes another one for another terminal.
  const terminalRef = useMemo(() => terminalRefOfData(data), [data.serverName, data.pane, data.windowId, data.ref]);
  const terminalWindow = useTerminalWindow(terminalRef, data.projectId);
  const listed = terminalWindow.sessions?.flatMap((session) => session.windows)
    .find((w) => (terminalRef.kind === 'windowId' ? w.windowId === terminalRef.windowId : w.ref === terminalRef.ref));
  const name = terminalWindow.row?.label || listed?.name;

  useEffect(() => {
    if (name) setTitle(name);
    // The callback is made anew at every render; the name is what changes.
  }, [name]);

  // A name whose number is not known may be the window another tab shows by number. Once known, it stays known: a window
  // that goes away afterwards is told by the terminal itself.
  const identified = useRef(false);
  identified.current ||= terminalRef.kind === 'windowId' || !!terminalWindow.row || !!listed;

  if (!terminalWindow.ready) return <LoadingState />;
  if (!identified.current) return <Unidentified onRetry={terminalWindow.refresh} />;
  return (
    <ExclusiveView viewKey={terminalViewKey(terminalRef, terminalWindow.sessions, terminalWindow.row)} isVisible>
      {() => <Shown {...props} terminalRef={terminalRef} terminalWindow={terminalWindow} />}
    </ExclusiveView>
  );
}

export default function TerminalTab(props: TabBodyProps<TabData['terminal']>) {
  return (
    <ReadScopeGate>
      {/* Nothing is read or connected while it is not seen, and what was read is not kept. */}
      {props.isVisible && <Seen key={terminalTabId(terminalRefOfData(props.data))} {...props} />}
    </ReadScopeGate>
  );
}
