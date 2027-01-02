import { useState, useSyncExternalStore } from 'react';
import type { ThreadSectionId } from '../../../threads/ThreadTree';

export const SIDEBAR_KEY = 'azito.frame.next.sidebar';
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 600;
export const SIDEBAR_DEFAULT_WIDTH = 320;

interface Layout {
  collapsed: boolean;
  width: number;
}

export interface SidebarLayout extends Layout {
  setCollapsed: (collapsed: boolean) => void;
  /** Draws the width without saving it, while it is being dragged. */
  resize: (width: number) => void;
  /** Draws the width and saves it. */
  commitWidth: (width: number) => void;
}

/** The saved object as it is; empty when there is none or it cannot be read. */
function readSaved(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? '{}');
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function loadLayout(): Layout {
  const saved = readSaved();
  const { collapsed, width } = saved.v === 1 ? saved : {};
  return {
    collapsed: collapsed === true,
    width: typeof width === 'number' && width >= SIDEBAR_MIN_WIDTH && width <= SIDEBAR_MAX_WIDTH ? width : SIDEBAR_DEFAULT_WIDTH,
  };
}

function save(patch: Partial<Layout> | { openThreads: number[] } | { closedSections: ThreadSectionId[] }): void {
  try {
    // Read again, so that fields this version does not know are written back.
    localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ ...readSaved(), v: 1, ...patch }));
  } catch {
    // Kept for this display only.
  }
}

export function useSidebarLayout(): SidebarLayout {
  const [layout, setLayout] = useState(loadLayout);
  const change = (next: Layout): void => {
    setLayout(next);
    save(next);
  };
  return {
    ...layout,
    setCollapsed: (collapsed) => change({ ...layout, collapsed }),
    resize: (width) => setLayout((now) => ({ ...now, width })),
    commitWidth: (width) => change({ ...layout, width }),
  };
}

function loadOpenThreads(): ReadonlySet<number> {
  const saved = readSaved();
  const ids = saved.v === 1 && Array.isArray(saved.openThreads) ? saved.openThreads : [];
  return new Set(ids.filter((id): id is number => Number.isInteger(id)));
}

/** The open rows as drawn now, shared by the lists on screen; null while there is none, and they are read again. */
let openThreads: ReadonlySet<number> | null = null;
const openListeners = new Set<() => void>();

function subscribeOpenThreads(listener: () => void): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
    if (openListeners.size === 0) openThreads = null;
  };
}

const readOpenThreads = (): ReadonlySet<number> => (openThreads ??= loadOpenThreads());

/** The threads whose rows are open; only their numbers are saved. */
export function useOpenThreads(): {
  open: ReadonlySet<number>;
  /** `listed`: every thread there is, to let go of the others; null while that is not known. */
  setOpen: (id: number, isOpen: boolean, listed: ReadonlySet<number> | null) => void;
} {
  const open = useSyncExternalStore(subscribeOpenThreads, readOpenThreads);
  return {
    open,
    setOpen: (id, isOpen, listed) => {
      const next = new Set([...readOpenThreads()].filter((other) => !listed || listed.has(other)));
      if (isOpen) next.add(id);
      else next.delete(id);
      openThreads = next;
      save({ openThreads: [...next] });
      openListeners.forEach((listener) => listener());
    },
  };
}

function loadClosedSections(): ThreadSectionId[] {
  const { v, closedSections } = readSaved();
  return v === 1 && Array.isArray(closedSections) ? closedSections.filter((id): id is ThreadSectionId => id === 'threads' || id === 'automations') : [];
}

/** The parts of a narrow screen's thread list that are folded, kept on the device. */
export function useClosedSections(): { isOpen: (id: ThreadSectionId) => boolean; toggle: (id: ThreadSectionId) => void } {
  const [closed, setClosed] = useState(loadClosedSections);
  return {
    isOpen: (id) => !closed.includes(id),
    toggle: (id) => {
      const next = closed.includes(id) ? closed.filter((other) => other !== id) : [...closed, id];
      setClosed(next);
      save({ closedSections: next });
    },
  };
}
