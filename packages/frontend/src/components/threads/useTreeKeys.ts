import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

interface TreeKeyRow {
  key: string;
  level: number;
  /** Undefined: nothing to open. */
  expanded?: boolean;
  /** It left the data and only keeps its place. */
  gone?: boolean;
}

interface TreeKeysOptions {
  rows: TreeKeyRow[];
  selectedKey: string | null;
  onToggle: (key: string) => void;
  onActivate: (key: string) => void;
  /** True from the first arrow until the focus leaves the tree. */
  onUsingKeys: (usingKeys: boolean) => void;
  /** Shift+F10 or the menu key, on a row. */
  onMenu: (key: string, element: HTMLElement) => void;
}

/**
 * The keys of a flat `tree`, and its one tab stop: the row the focus is on while the tree has it, else the selected one,
 * else the first. A row that goes away hands its place to the one that comes into it.
 */
export function useTreeKeys({ rows, selectedKey, onToggle, onActivate, onUsingKeys, onMenu }: TreeKeysOptions) {
  const elements = useRef(new Map<string, HTMLDivElement>());
  const [cursor, setCursor] = useState<string | null>(null);
  const hasFocus = useRef(false);
  const lastIndex = useRef(0);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const has = (key: string | null): key is string => key !== null && rows.some((row) => row.key === key);
  const tabKey = has(cursor)
    ? cursor
    : cursor !== null
      ? rows[Math.min(lastIndex.current, rows.length - 1)]?.key
      : has(selectedKey) ? selectedKey : rows[0]?.key;

  // The row that has the focus before this draw: moving its element takes the focus away.
  const focusedBefore = [...elements.current].find(([, element]) => element === document.activeElement)?.[0];

  useLayoutEffect(() => {
    const before = focusedBefore === undefined ? undefined : elements.current.get(focusedBefore);
    if (before && document.activeElement !== before) before.focus();
    const index = rows.findIndex((row) => row.key === tabKey);
    if (index >= 0) lastIndex.current = index;
    // Removing or moving the focused row drops the focus on the page.
    if (hasFocus.current && document.activeElement === document.body && tabKey !== undefined) elements.current.get(tabKey)?.focus();
    // The focused row left: the nearest one that is still there takes over.
    if (hasFocus.current && rows[index]?.gone && document.activeElement === elements.current.get(rows[index].key)) focusNear(index);
  });

  /** Focuses the row in that place, or the nearest one after, then before, that can be used. False when there is none. */
  const focusNear = (index: number): boolean => {
    const near = rows.slice(index).find((row) => !row.gone) ?? rows.slice(0, index).reverse().find((row) => !row.gone);
    if (near) move(near.key);
    return near !== undefined;
  };

  const move = (key: string | undefined) => {
    if (key !== undefined) elements.current.get(key)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const index = rows.findIndex((row) => row.key === tabKey);
    const row = rows[index];
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case 'ArrowUp': move(rows[index - 1]?.key); break;
      case 'ArrowDown': move(rows[index + 1]?.key); break;
      case 'Home': move(rows[0].key); break;
      case 'End': move(rows[rows.length - 1].key); break;
      case 'ArrowRight':
        if (row.expanded === false) onToggle(row.key);
        else if (row.expanded && rows[index + 1]?.level > row.level) move(rows[index + 1].key);
        break;
      case 'ArrowLeft':
        if (row.expanded) onToggle(row.key);
        else move(rows.slice(0, index).reverse().find((above) => above.level < row.level)?.key);
        break;
      case 'Enter':
      case ' ':
        onActivate(row.key);
        break;
      case 'F10':
      case 'ContextMenu': {
        const element = elements.current.get(row.key);
        if ((event.key === 'F10' && !event.shiftKey) || !element) return;
        onMenu(row.key, element);
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') onUsingKeys(true);
  };

  return {
    focusNear,
    elementOf: (key: string) => elements.current.get(key),
    treeProps: {
      onKeyDown,
      onBlur: (event: FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        // A row taken away while focused blurs too; it is not the person leaving.
        // Or from a button of a row.
        const left = rowsRef.current.some((row) => elements.current.get(row.key)?.contains(event.target));
        if (!left) return;
        hasFocus.current = false;
        setCursor(null);
        onUsingKeys(false);
      },
    },
    itemProps: (key: string) => ({
      tabIndex: key === tabKey ? 0 : -1,
      ref: (element: HTMLDivElement | null) => {
        if (element) elements.current.set(key, element);
        else elements.current.delete(key);
      },
      onFocus: () => {
        hasFocus.current = true;
        setCursor(key);
      },
    }),
  };
}
