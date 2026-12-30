import type { ReactNode, Ref } from 'react';
import { PlaceFolder, PlaceProject } from '../../../threads/PlacePicker';
import type { Place, ThreadPlace } from '../../../threads/useThreadPlace';

interface GitPlaceHeadProps {
  place: Place | undefined;
  context: ThreadPlace;
  onChange: (place: Place) => void;
  actions?: ReactNode;
  /** On the working tree choice, for what opens it from elsewhere. */
  folderRef?: Ref<HTMLDivElement>;
}

/** Which project, server and working tree a Git or diff tab is of, with what can be done about it at the right. */
export default function GitPlaceHead({ place, context, onChange, actions, folderRef }: GitPlaceHeadProps) {
  return (
    <div className="git-head">
      <div className="git-head-row">
        {!context.isProjectFixed && (
          <div className="git-project">
            <PlaceProject place={place} context={context} onChange={onChange} />
          </div>
        )}
        {actions && <div className="git-actions">{actions}</div>}
      </div>
      {place && context.project === 'ok' && (
        <div ref={folderRef} className="git-folder">
          <PlaceFolder place={place} context={context} onChange={onChange} />
        </div>
      )}
    </div>
  );
}
