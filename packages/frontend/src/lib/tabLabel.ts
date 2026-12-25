import type { TFunction } from 'i18next';
import type { PersistedTab } from '../hooks/useTabPersistence';

/**
 * The name to show for a tab whose name is made from its type: the saved `label` was written in the language of the
 * moment it was opened and is never rewritten. Every other tab (a file, a task, a unit...) keeps its saved name.
 */
export function resolveTabLabel(
  tab: PersistedTab,
  projects: ReadonlyArray<{ id: number; name: string }>,
  t: TFunction<'workspace'>,
): string {
  const projectName = projects.find((p) => p.id === tab.projectId)?.name;
  if (tab.type === 'settings' && projectName !== undefined) return t('tab.labels.projectSettings', { name: projectName });
  if (tab.type === 'project-tasks' && projectName !== undefined) return t('tab.labels.projectTasks', { name: projectName });
  if (tab.type === 'diff' && tab.diffData) return t('tab.labels.diff', { base: tab.diffData.baseBranch || 'HEAD' });
  if (tab.type === 'browser' && tab.browserData) return t('tab.labels.browser', { server: tab.browserData.serverName });
  if (tab.type === 'chat' && tab.chatData?.sessionId === undefined) return t('tab.labels.chat');
  return tab.label;
}
