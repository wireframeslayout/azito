import { useNavigate } from 'react-router-dom';
import type { AutomationView } from '@azito/contract';
import { paths } from '../../paths';
import type { OpenTab } from '../frame/next/tabs/tabTypes';
import { focusScreenTab } from './focusTab';
import type { Destination } from './review/destinationOf';

/** What of a project's screen each place to put something right is. */
const PROJECT_SECTIONS = { servers: 'settings', repositories: 'repositories', skills: 'skills' } as const;

/** Takes a person to where a problem of an automation is put right. */
export function useGoToFix(open: OpenTab): (automation: AutomationView, destination: Destination) => void {
  const navigate = useNavigate();
  return (automation, destination) => {
    if (destination === 'form') {
      open('automation', { automationId: automation.id });
      focusScreenTab(`automation:${automation.id}`);
    } else if (destination === 'profiles') navigate(paths.settings('execution-profiles'));
    else open('project', { projectId: automation.projectId, section: PROJECT_SECTIONS[destination] });
  };
}
