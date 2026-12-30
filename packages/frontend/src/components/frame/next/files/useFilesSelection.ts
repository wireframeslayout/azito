import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../../../hooks/useConfirm';
import { savedFiles, type SavedFile } from '../../../../lib/fileSaved';
import { changeOf, type FileChange } from '../../../files/fileChange';
import type { Place } from '../../../threads/useThreadPlace';
import type { FilesData, TabBodyProps } from '../tabs/tabTypes';

/** A file chosen in a list: of the folder by its path, of the storage by its key and name. */
export type Chosen = { path: string; line?: number } | { storageKey: string; storageName: string };

const NOTHING = { path: undefined, storageKey: undefined, storageName: undefined };

/** What the lists are looking at. An answer of another one is not for what is on screen. */
export function scopeOf({ source, place }: Pick<FilesData, 'source' | 'place'>): string {
  return source === 'storage'
    ? `storage\n${place?.projectId}`
    : `folder\n${place?.projectId}\n${place?.serverName}\n${place?.root}`;
}

const chosenName = ({ source, path, storageName }: FilesData): string | undefined =>
  (source === 'storage' ? storageName : path?.split(/[\\/]/).filter(Boolean).pop());

/**
 * What a files tab has chosen, and the one way to choose something else: with an unsaved edit it asks first, once, and
 * leaves everything as it was when told so.
 */
export function useFilesSelection<D extends FilesData>({ data, setData, setDirty }: Pick<TabBodyProps<D>, 'data' | 'setData' | 'setDirty'>) {
  const { t } = useTranslation(['workspace']);
  const confirm = useConfirm();
  // The newest of what is kept: an answer that comes late must not write back what was there when it was asked for.
  const current = useRef(data);
  current.current = data;
  const dirty = useRef(false);
  const asking = useRef(false);
  const [line, setLine] = useState<number>();
  /** The name of a chosen file that was deleted in the list. */
  const [gone, setGone] = useState<string>();
  /** Where the file being edited went to, when it was renamed or moved in the list. */
  const [renamed, setRenamedState] = useState<Chosen>();
  // Read by a change that may come before the next render.
  const movedTo = useRef<Chosen>(undefined);
  const setRenamed = (file: Chosen | undefined) => {
    movedTo.current = file;
    setRenamedState(file);
  };

  // Saved again, the deleted file is there again.
  useEffect(() => {
    const listen = (event: Event) => {
      const { detail } = event as CustomEvent<SavedFile>;
      const { source, place, path } = current.current;
      if (source === 'folder' && detail.serverName === place?.serverName && detail.path === path) setGone(undefined);
    };
    savedFiles.addEventListener('saved', listen);
    return () => savedFiles.removeEventListener('saved', listen);
  }, []);

  const update = (patch: Partial<FilesData>) => {
    current.current = { ...current.current, ...patch };
    setData(current.current);
  };

  const setEditorDirty = (isDirty: boolean) => {
    dirty.current = isDirty;
    const name = chosenName(current.current);
    setDirty(isDirty, name === undefined ? undefined : [name]);
  };

  /** Leaves what is chosen for what `apply` puts there; false when the person stays. */
  const leave = async (apply: () => void): Promise<boolean> => {
    if (asking.current) return false;
    if (dirty.current) {
      asking.current = true;
      const ok = await confirm({
        title: t('threadFiles.discardTitle'),
        message: t('threadFiles.discardMessage', { name: chosenName(current.current) }),
        confirmLabel: t('threadFiles.discard'),
        danger: true,
      }).finally(() => { asking.current = false; });
      if (!ok) return false;
      setEditorDirty(false);
    }
    setGone(undefined);
    setRenamed(undefined);
    apply();
    return true;
  };

  const isChosen = (file: Chosen): boolean => ('path' in file ? current.current.path === file.path : current.current.storageKey === file.storageKey);

  /** `scope`: that of the list the file was chosen in. True once the file is the chosen one. */
  const open = async (scope: string, file: Chosen): Promise<boolean> => {
    if (scope !== scopeOf(current.current)) return false;
    const at = 'path' in file ? file.line : undefined;
    if (isChosen(file)) {
      setLine(at);
      return true;
    }
    return leave(() => {
      setLine(at);
      update({ ...NOTHING, ...('path' in file ? { path: file.path } : { storageKey: file.storageKey, storageName: file.storageName }) });
    });
  };

  const changePlace = (place: Place) => leave(() => update({ ...NOTHING, place }));
  const changeSource = (source: FilesData['source']) => leave(() => update({ ...NOTHING, source }));
  const close = () => leave(() => update(NOTHING));

  /** A change made in the list of `scope` (one of this place, or one that was left while it was at work). */
  const applyChange = (scope: string, change: FileChange) => {
    // Paths are absolute, so the working tree does not matter; the server and the project do.
    const owner = (value: string) => value.split('\n').slice(0, value.startsWith('folder\n') ? 3 : 2).join('\n');
    if (owner(scope) !== owner(scopeOf(current.current))) return;
    const { source, path, storageKey, storageName } = current.current;
    const at = source === 'storage' ? storageKey : path;
    const onScreen = at === undefined ? null : changeOf(at, change);
    // A file that moved under an edit may move again, or back.
    const pending = movedTo.current;
    const changed = onScreen ?? (pending ? changeOf('path' in pending ? pending.path : pending.storageKey, change) : null);
    if (!changed) return;
    if (changed.removed) {
      setRenamed(undefined);
      setGone(chosenName(current.current));
      // The editor stays for the edit; without one there is nothing to keep.
      if (!dirty.current) update(NOTHING);
      return;
    }
    const pendingName = pending && !('path' in pending) ? pending.storageName : storageName!;
    const next: Chosen = source === 'storage'
      ? { storageKey: changed.path, storageName: changed.name ?? pendingName }
      : { path: changed.path };
    if (!dirty.current) update(next);
    else setRenamed(isChosen(next) && (!('storageName' in next) || next.storageName === storageName) ? undefined : next);
  };

  return {
    line, gone, renamed, setEditorDirty, open, changePlace, changeSource, close, applyChange,
    openRenamed: () => leave(() => update({ ...NOTHING, ...renamed })),
    /** The place the thread starts at, or the server that was found for a project: nothing is left by it. */
    resolvePlace: (place: Place) => update({ place }),
    /** Lists another folder of the same server and keeps the chosen file, edit and all. */
    keepAndList: (root: string) => update({ place: { ...current.current.place!, root } }),
  };
}

export type FilesSelection = ReturnType<typeof useFilesSelection>;
