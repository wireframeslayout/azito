import { useRef, useState } from 'react';
import type { FileEntry } from '../files/backend/FilesBackend';

export interface StorageSelection {
  /** The selected entries that are shown; an entry the filter hides is never acted on. */
  chosen: FileEntry[];
  /** Something is selected, even if the filter hides all of it. */
  hasAny: boolean;
  /** The row that holds the list's one tab stop. */
  active: string | null;
  isSelected: (path: string) => boolean;
  setActive: (path: string | null) => void;
  selectOnly: (path: string) => void;
  toggle: (path: string) => void;
  /** From the last row selected without Shift to this one. */
  extendTo: (path: string) => void;
  selectAll: () => void;
  clear: () => void;
  /** Forgets entries that are gone after a refresh. */
  retain: (entries: FileEntry[]) => void;
}

export function useStorageSelection(visible: FileEntry[]): StorageSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [activePath, setActivePath] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const active = visible.some((entry) => entry.path === activePath) ? activePath : visible[0]?.path ?? null;

  function select(paths: Iterable<string>, at: string) {
    setSelected(new Set(paths));
    setActivePath(at);
  }

  return {
    chosen: visible.filter((entry) => selected.has(entry.path)),
    hasAny: selected.size > 0,
    active,
    isSelected: (path) => selected.has(path),
    setActive: setActivePath,
    selectOnly: (path) => { anchor.current = path; select([path], path); },
    toggle: (path) => {
      anchor.current = path;
      select(selected.has(path) ? [...selected].filter((item) => item !== path) : [...selected, path], path);
    },
    extendTo: (path) => {
      const paths = visible.map((entry) => entry.path);
      const from = anchor.current !== null && paths.includes(anchor.current) ? anchor.current : active ?? path;
      anchor.current = from;
      const [start, end] = [paths.indexOf(from), paths.indexOf(path)].sort((a, b) => a - b);
      select(paths.slice(start, end + 1), path);
    },
    selectAll: () => setSelected(new Set(visible.map((entry) => entry.path))),
    clear: () => { anchor.current = null; setSelected(new Set()); },
    retain: (entries) => {
      const paths = new Set(entries.map((entry) => entry.path));
      setSelected((previous) => new Set([...previous].filter((path) => paths.has(path))));
    },
  };
}
