import type { ComponentType } from 'react';
import type { IconName } from '../../../ui/Icon';
import type { ProjectSectionId, TabBodyProps, TabData } from '../tabs/tabTypes';
import ProjectFiles from './ProjectFiles';
import ProjectGit from './ProjectGit';
import ProjectRepositories from './ProjectRepositories';
import ProjectSettingsSection from './ProjectSettingsSection';
import ProjectSkills from './ProjectSkills';
import ProjectThreads from './ProjectThreads';
import ProjectWiki from './ProjectWiki';
import ProjectWorkflows from './ProjectWorkflows';

export type ProjectSectionProps = Pick<TabBodyProps<TabData['project']>, 'data' | 'isVisible' | 'open' | 'setData' | 'setDirty'> & {
  /** Goes to the settings, where a folder is registered. */
  onSettings: () => void;
};

export interface ProjectSection {
  id: ProjectSectionId;
  labelKey: string;
  icon: IconName;
  /** Also shown for "all", which has no project of its own. */
  ofAll: boolean;
  /** Where a tab that has not chosen a section starts: a project's, or the one of all. */
  startOf?: 'project' | 'all';
  /** Stays on screen, with what was written in it, after the project is gone. */
  keepsWhenGone: boolean;
  Body: ComponentType<ProjectSectionProps>;
}

/** The sections of a project's tab, in the order they are shown. */
export const PROJECT_SECTIONS: readonly ProjectSection[] = [
  { id: 'wiki', labelKey: 'projectTab.sections.wiki', icon: 'wiki', ofAll: true, keepsWhenGone: true, Body: ProjectWiki },
  { id: 'skills', labelKey: 'projectTab.sections.skills', icon: 'sidekicks', ofAll: true, keepsWhenGone: false, Body: ProjectSkills },
  { id: 'workflows', labelKey: 'projectTab.sections.workflows', icon: 'workflow', ofAll: true, keepsWhenGone: false, Body: ProjectWorkflows },
  { id: 'files', labelKey: 'projectTab.sections.files', icon: 'folder-open', ofAll: false, startOf: 'project', keepsWhenGone: true, Body: ProjectFiles },
  { id: 'git', labelKey: 'projectTab.sections.git', icon: 'git-commit', ofAll: false, keepsWhenGone: false, Body: ProjectGit },
  { id: 'repositories', labelKey: 'projectTab.sections.repositories', icon: 'repos', ofAll: false, keepsWhenGone: false, Body: ProjectRepositories },
  { id: 'threads', labelKey: 'projectTab.sections.threads', icon: 'transcript', ofAll: true, startOf: 'all', keepsWhenGone: false, Body: ProjectThreads },
  { id: 'settings', labelKey: 'projectTab.sections.settings', icon: 'settings', ofAll: false, keepsWhenGone: false, Body: ProjectSettingsSection },
];
