import { useTranslation } from 'react-i18next';
import { RootSwitcher } from '../files/RootSwitcher';
import { FormSelect } from '../ui';
import ProjectChoice from './ProjectChoice';
import type { Place, ThreadPlace } from './useThreadPlace';

interface PlacePartProps {
  place: Place | undefined;
  context: ThreadPlace;
  onChange: (place: Place) => void;
}

/** Which project: the thread's own first, then any other. */
export function PlaceProject({ place, context, onChange }: PlacePartProps) {
  return (
    <ProjectChoice
      variant="field"
      value={place?.projectId ?? null}
      threadProjects={context.threadProjectIds}
      missing={context.project === 'missing'}
      onChange={(projectId) => onChange(context.threadProjectIds.includes(projectId) ? { projectId } : { projectId, outside: true })}
    />
  );
}

/** Which server of the project, and which of its working trees. */
export function PlaceFolder({ place, context, onChange }: PlacePartProps & { place: Place }) {
  const { t } = useTranslation('workspace');
  const { servers, server } = context;
  const usable = servers.filter((row) => row.workingDirectory);
  const choose = (serverName: string) => {
    const row = usable.find((candidate) => candidate.serverName === serverName)!;
    onChange({ ...place, serverName, root: row.workingDirectory! });
  };
  return (
    <div className="place-folder">
      {(usable.length > 1 || (!server && usable.length > 0)) && (
        <div className="place-server">
          <FormSelect aria-label={t('place.server')} value={server ? place.serverName : ''} onChange={(event) => choose(event.target.value)}>
            <option value="" disabled>{t('place.serverMissing', { server: place.serverName })}</option>
            {usable.map((row) => <option key={row.serverName} value={row.serverName}>{row.serverName}</option>)}
          </FormSelect>
        </div>
      )}
      {server?.workingDirectory && place.root !== undefined && (
        <RootSwitcher
          key={`${place.projectId}\n${server.serverName}`}
          serverName={server.serverName}
          projectId={place.projectId}
          selectedPath={place.root === server.workingDirectory ? null : place.root}
          nameUnlisted
          onSelect={(path) => {
            const root = path ?? server.workingDirectory!;
            if (root !== place.root) onChange({ ...place, root });
          }}
        />
      )}
    </div>
  );
}
