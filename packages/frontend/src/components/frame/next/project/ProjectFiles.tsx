import ReadScopeGate from '../../../ReadScopeGate';
import { FilesView } from '../files/FilesTab';
import type { FilesData } from '../tabs/tabTypes';
import type { ProjectSectionProps } from './projectSections';
import StartThreadHere from './StartThreadHere';

export default function ProjectFiles(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Files {...props} />
    </ReadScopeGate>
  );
}

function Files({ data, isVisible, open, setData, setDirty, onSettings }: ProjectSectionProps) {
  const projectId = data.projectId!;
  const files: FilesData = data.files ?? { source: 'folder', place: { projectId } };
  const { serverName, root } = (files.source === 'folder' && files.place) || {};
  return (
    <FilesView
      owner={{ kind: 'project', projectId, isVisible }}
      data={files}
      open={open}
      setData={(next) => setData({ files: next })}
      setDirty={setDirty}
      onSettings={onSettings}
      headExtra={files.source === 'storage' || root !== undefined
        ? <StartThreadHere projectId={projectId} serverName={serverName} root={root} />
        : undefined}
    />
  );
}
