import { useState } from 'react';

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

function saveLayout(layout: Layout): void {
  try {
    // Read again, so that fields this version does not know are written back.
    localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ ...readSaved(), v: 1, ...layout }));
  } catch {
    // Kept for this display only.
  }
}

export function useSidebarLayout(): SidebarLayout {
  const [layout, setLayout] = useState(loadLayout);
  const change = (next: Layout): void => {
    setLayout(next);
    saveLayout(next);
  };
  return {
    ...layout,
    setCollapsed: (collapsed) => change({ ...layout, collapsed }),
    resize: (width) => setLayout((now) => ({ ...now, width })),
    commitWidth: (width) => change({ ...layout, width }),
  };
}
