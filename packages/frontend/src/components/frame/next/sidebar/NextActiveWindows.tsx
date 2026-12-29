import { useMemo } from 'react';
import { useCrossProjectNavigation } from '../../../../hooks/useCrossProjectNavigation';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import type { ConnectPaneFn } from '../../../../lib/terminalRef';
import { openTargetOfRef } from '../../../../lib/terminalTargetOpen';
import { buildWindowIndex } from '../../../../lib/windowDisplay';
import { taskWindowEntries } from '../../../../lib/windowTask';
import ActiveWindowsSection from '../../../workspace/ActiveWindowsSection';

const COLLAPSE_KEY = 'azito.frame.next.activeWindowsCollapsed';

/** The active windows in the new screen. `onOpen` is called when a terminal or a task is asked for. */
export default function NextActiveWindows({ onOpen }: { onOpen?: () => void }) {
  const { allProjects, allTasks } = useWorkspaceCatalog();
  const { openTerminal, openTaskInProject } = useCrossProjectNavigation();
  const titleData = useMemo(() => ({
    windowById: buildWindowIndex(allProjects, allTasks, null),
    taskById: new Map(allTasks.map((task) => [task.id, task])),
  }), [allProjects, allTasks]);
  const taskWindows = useMemo(() => taskWindowEntries(allTasks), [allTasks]);

  const connectPane: ConnectPaneFn = (refOrServerName, targetOrProjectId, projectId) => {
    if (typeof refOrServerName === 'string') {
      openTerminal({ serverName: refOrServerName, target: targetOrProjectId as string }, projectId);
    } else {
      openTerminal(openTargetOfRef(refOrServerName), targetOrProjectId as number | undefined);
    }
    onOpen?.();
  };

  return (
    <ActiveWindowsSection
      titleData={titleData}
      taskWindows={taskWindows}
      connectPane={connectPane}
      openTask={(taskId, _title, projectId) => { openTaskInProject(taskId, projectId); onOpen?.(); }}
      collapseStorageKey={COLLAPSE_KEY}
    />
  );
}
