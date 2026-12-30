import { useEffect, useRef, useState } from 'react';
import { useServerPathApi } from '../../../../hooks/useServerPath';
import { useThreadPlace, type Place } from '../../../threads/useThreadPlace';
import type { ThreadDetail } from '../../../threads/threadTypes';

/** A place with its folder. */
export type FolderPlace = Required<Pick<Place, 'projectId' | 'serverName' | 'root'>> & Pick<Place, 'outside'>;

export interface SavedPlace {
  projectId?: number;
  serverName?: string;
  path?: string;
  outside?: boolean;
}

/**
 * The place of a Git or diff tab: the saved one, or the one on the way to replace it (not yet with its folder, or not yet
 * resolved). While one is on the way, nothing of the saved one is to be shown.
 *
 * `resolve` asks what the tab needs of a new place and answers with what puts it there; an answer for a place that is no
 * longer on the way is not applied.
 */
export function useGitPlace(thread: ThreadDetail, saved: SavedPlace, resolve: (place: FolderPlace) => Promise<() => void>) {
  const [pending, setPending] = useState<Place>();
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current: Place | undefined = saved.projectId === undefined
    ? undefined
    : { projectId: saved.projectId, serverName: saved.serverName, root: saved.path, outside: saved.outside };
  const place = pending ?? current;
  const context = useThreadPlace(thread, place, setPending);
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;
  const serverPathApi = useServerPathApi();
  const isApiKnown = !!pending?.serverName && !!serverPathApi(pending.serverName);

  useEffect(() => {
    setFailure(null);
    if (!pending?.serverName || pending.root === undefined || !isApiKnown) return;
    let stale = false;
    resolveRef.current(pending as FolderPlace).then(
      (apply) => {
        if (stale) return;
        apply();
        setPending(undefined);
      },
      (error: unknown) => { if (!stale) setFailure(error instanceof Error ? error.message : String(error)); },
    );
    return () => { stale = true; };
  }, [pending, attempt, isApiKnown]);

  return {
    place,
    context,
    /** The saved place is the one chosen, and it has its folder. */
    isSettled: pending === undefined && current?.serverName !== undefined && current.root !== undefined,
    failure,
    retry: () => setAttempt((n) => n + 1),
    choose: (next: Place) => setPending(next),
  };
}
