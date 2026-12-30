import ReadScopeGate from '../../../ReadScopeGate';
import { diffTabId } from '../git/gitTabIds';
import { GitView } from '../git/GitTab';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import type { TabData } from '../tabs/tabTypes';
import type { ProjectSectionProps } from './projectSections';
import StartThreadHere from './StartThreadHere';

export default function ProjectGit(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Git {...props} />
    </ReadScopeGate>
  );
}

function Git({ data, isVisible, open, setData, onSettings }: ProjectSectionProps) {
  const projectId = data.projectId!;
  const { serverName, path } = data.git ?? {};
  return (
    <GitView
      owner={{ kind: 'project', projectId, isVisible }}
      saved={{ projectId, serverName, path }}
      isVisible={isVisible}
      onPlace={async (next) => () => setData({ git: { serverName: next.serverName, path: next.root } })}
      onOpenDiff={(diff) => {
        const next: TabData['diff'] = { projectId, serverName: serverName!, path: path!, untracked: true, ...diff };
        open('diff', next);
        // The row that had the keyboard is put away with this tab.
        focusWhenUsable(() => document.getElementById(panelDomId('', diffTabId(next))));
      }}
      renderExtra={() => <StartThreadHere projectId={projectId} serverName={serverName} root={path} />}
      onSettings={onSettings}
    />
  );
}
