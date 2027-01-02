import { useMemo, useRef } from 'react';
import { useCrossProjectNavigation } from '../../../../hooks/useCrossProjectNavigation';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import type { ConnectPaneFn } from '../../../../lib/terminalRef';
import { openTargetOfRef } from '../../../../lib/terminalTargetOpen';
import { buildWindowIndex } from '../../../../lib/windowDisplay';
import { taskWindowEntries } from '../../../../lib/windowTask';
import ActiveWindowsSection from '../../../workspace/ActiveWindowsSection';

const COLLAPSE_KEY = 'azito.frame.next.activeWindowsCollapsed';

/** The active windows in the new screen. `pinnedUnderList`: under the thread list of a narrow screen, which covers the tabs. */
export default function NextActiveWindows({ pinnedUnderList = false }: { pinnedUnderList?: boolean }) {
  const { allProjects, allTasks } = useWorkspaceCatalog();
  const { openTerminal, openTaskInProject } = useCrossProjectNavigation();
  const titleData = useMemo(() => ({
    windowById: buildWindowIndex(allProjects, allTasks, null),
    taskById: new Map(allTasks.map((task) => [task.id, task])),
  }), [allProjects, allTasks]);
  const taskWindows = useMemo(() => taskWindowEntries(allTasks), [allTasks]);

  // Given by the row just before it opens; goes with the request, and is called if the person says yes.
  const markSeen = useRef<() => void>(undefined);

  const connectPane: ConnectPaneFn = (refOrServerName, targetOrProjectId, projectId) => {
    const onAccepted = markSeen.current;
    if (typeof refOrServerName === 'string') {
      openTerminal({ serverName: refOrServerName, target: targetOrProjectId as string, onAccepted }, projectId);
    } else {
      openTerminal({ ...openTargetOfRef(refOrServerName), onAccepted }, targetOrProjectId as number | undefined);
    }
  };

  return (
    <ActiveWindowsSection
      titleData={titleData}
      taskWindows={taskWindows}
      connectPane={connectPane}
      openTask={(taskId, _title, projectId) => openTaskInProject(taskId, projectId, markSeen.current)}
      holdSeen={(mark) => { markSeen.current = mark; }}
      collapseStorageKey={COLLAPSE_KEY}
      pinnedUnderList={pinnedUnderList}
    />
  );
}
