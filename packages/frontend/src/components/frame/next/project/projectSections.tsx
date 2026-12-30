import type { ComponentType } from 'react';
import type { IconName } from '../../../ui/Icon';
import type { ProjectSectionId, TabBodyProps, TabData } from '../tabs/tabTypes';
import ProjectFiles from './ProjectFiles';
import ProjectGit from './ProjectGit';
import ProjectRepositories from './ProjectRepositories';
import ProjectSettingsSection from './ProjectSettingsSection';
import ProjectThreads from './ProjectThreads';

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
  /** Stays on screen, with what was written in it, after the project is gone. */
  keepsWhenGone: boolean;
  Body: ComponentType<ProjectSectionProps>;
}

/** The sections of a project's tab, in the order they are shown. The first one that applies is where a tab starts. */
export const PROJECT_SECTIONS: readonly ProjectSection[] = [
  { id: 'files', labelKey: 'projectTab.sections.files', icon: 'folder-open', ofAll: false, keepsWhenGone: true, Body: ProjectFiles },
  { id: 'git', labelKey: 'projectTab.sections.git', icon: 'git-commit', ofAll: false, keepsWhenGone: false, Body: ProjectGit },
  { id: 'threads', labelKey: 'projectTab.sections.threads', icon: 'transcript', ofAll: true, keepsWhenGone: false, Body: ProjectThreads },
  { id: 'repositories', labelKey: 'projectTab.sections.repositories', icon: 'repos', ofAll: false, keepsWhenGone: false, Body: ProjectRepositories },
  { id: 'settings', labelKey: 'projectTab.sections.settings', icon: 'settings', ofAll: false, keepsWhenGone: false, Body: ProjectSettingsSection },
];
