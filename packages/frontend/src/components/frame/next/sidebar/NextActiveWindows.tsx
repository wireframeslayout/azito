import { useMemo, useRef } from 'react';
import { useCrossProjectNavigation } from '../../../../hooks/useCrossProjectNavigation';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import type { ConnectPaneFn } from '../../../../lib/terminalRef';
import { openTargetOfRef } from '../../../../lib/terminalTargetOpen';
import { buildWindowIndex } from '../../../../lib/windowDisplay';
import { taskWindowEntries } from '../../../../lib/windowTask';
import ActiveWindowsSection from '../../../workspace/ActiveWindowsSection';

const COLLAPSE_KEY = 'azito.frame.next.activeWindowsCollapsed';

/** The active windows in the new screen. `through` runs the opening, where something has to be put away first. */
export default function NextActiveWindows({ through = (open) => open() }: { through?: (open: () => void) => void }) {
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
    through(() => {
      if (typeof refOrServerName === 'string') {
        openTerminal({ serverName: refOrServerName, target: targetOrProjectId as string, onAccepted }, projectId);
      } else {
        openTerminal({ ...openTargetOfRef(refOrServerName), onAccepted }, targetOrProjectId as number | undefined);
      }
    });
  };

  return (
    <ActiveWindowsSection
      titleData={titleData}
      taskWindows={taskWindows}
      connectPane={connectPane}
      openTask={(taskId, _title, projectId) => {
        const onAccepted = markSeen.current;
        through(() => openTaskInProject(taskId, projectId, onAccepted));
      }}
      holdSeen={(mark) => { markSeen.current = mark; }}
      collapseStorageKey={COLLAPSE_KEY}
    />
  );
}
