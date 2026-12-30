import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { longPressStyle, useLongPress } from '../../../../hooks/useLongPress';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { useTabStripScrolling } from '../../../../hooks/useTabStripScrolling';
import { Icon } from '../../../ui/Icon';
import { panelDomId, tabDomId } from './domIds';
import type { TabItem } from './useNextTabs';
import './nextTabs.css';

/** A press this soon and this near the last one is the second of two made at once: what it lands on has just moved there. */
const REPEAT_MS = 500;
const REPEAT_PX = 24;

interface NextTabBarProps {
  /** See `tabDomId`. */
  scope: string;
  items: TabItem[];
  activeId: string | null;
  /** Names the row. */
  label: string;
  /** Controls at the end of the row. */
  actions: ReactNode;
  onSelect: (key: string) => void;
  /** Selects the tab and takes the keyboard to its content. */
  onEnter: (key: string) => void;
  onClose: (key: string) => void;
  onMove: (key: string, toIndex: number) => void;
  onMenu: (key: string, x: number, y: number) => void;
  onDragStart: (key: string) => void;
  onDragEnd: () => void;
  onFocus: () => void;
}

/**
 * A row of tabs: arrows move between them, Enter selects one, ArrowDown goes into its content, Delete closes, Alt+Shift+arrows
 * reorder, and Shift+F10 opens the menu. Dropping is left to the pane around the row.
 */
export default function NextTabBar({
  scope, items, activeId, label, actions, onSelect, onEnter, onClose, onMove, onMenu, onDragStart, onDragEnd, onFocus,
}: NextTabBarProps) {
  const { t } = useTranslation('workspace');
  const { attachRef, elRef } = useTabStripScrolling(activeId);
  const longPress = useLongPress();
  // A row moves as a page gets its title, or a tab goes: a "×" is taken only if the press began on it.
  const guard = usePressGuard(() => {});
  const lastClose = useRef<{ at: number; x: number; y: number } | null>(null);
  const closeByPointer = (event: MouseEvent, item: TabItem) => {
    const before = lastClose.current;
    // What this lets go of is not got back, so a second press does not go on to the next one.
    if (item.releases && event.detail > 0 && before
      && Date.now() - before.at < REPEAT_MS && Math.hypot(event.clientX - before.x, event.clientY - before.y) < REPEAT_PX) return;
    lastClose.current = { at: Date.now(), x: event.clientX, y: event.clientY };
    onClose(item.key);
  };
  const focusTab = (key: string) => elRef.current?.querySelector<HTMLElement>(`[id="${tabDomId(scope, key)}"]`)?.focus();

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const { key } = items[index];
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
    if (step !== 0 && event.altKey && event.shiftKey) {
      // Past an end nothing moves.
      if (items[index + step]) onMove(key, index + step);
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const rect = event.currentTarget.getBoundingClientRect();
      onMenu(key, rect.left, rect.bottom);
    } else if (modified) {
      return;
    } else if (step !== 0) {
      focusTab(items[(index + step + items.length) % items.length].key);
    } else if (event.key === 'Home' || event.key === 'End') {
      focusTab(items[event.key === 'Home' ? 0 : items.length - 1].key);
    } else if (event.key === 'ArrowDown') {
      onEnter(key);
    } else if (event.key === 'Delete' && items[index].closable && !(event.repeat && items[index].releases)) {
      onClose(key);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div className="next-tabbar" onFocus={onFocus}>
      <div className="next-tabs" role="tablist" aria-label={label} ref={attachRef} {...guard.handlers}>
        {items.map((item, index) => {
          const active = item.key === activeId;
          return (
            <div
              key={item.key}
              role="presentation"
              className={active ? 'next-tab is-active' : 'next-tab'}
              data-tab-id={item.key}
              draggable
              style={longPressStyle}
              {...longPress((x, y) => onMenu(item.key, x, y))}
              onContextMenu={(event) => { event.preventDefault(); onMenu(item.key, event.clientX, event.clientY); }}
              onDragStart={(event) => {
                event.dataTransfer.setData('text/plain', item.title);
                // Tells the drag from one of files.
                event.dataTransfer.setData('application/x-azito-tab', item.key);
                event.dataTransfer.effectAllowed = 'move';
                onDragStart(item.key);
              }}
              onDragEnd={onDragEnd}
            >
              <button
                type="button"
                role="tab"
                id={tabDomId(scope, item.key)}
                className="next-tab-select"
                aria-selected={active}
                aria-controls={active ? panelDomId(scope, item.key) : undefined}
                aria-keyshortcuts={`ArrowDown ${item.closable ? 'Delete ' : ''}Shift+F10 Alt+Shift+ArrowLeft Alt+Shift+ArrowRight`}
                tabIndex={active ? 0 : -1}
                title={item.title}
                onClick={() => onSelect(item.key)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                <span className="next-tab-icon" style={{ color: item.icon.color }} aria-hidden="true"><Icon name={item.icon.name} size={14} /></span>
                <span className="next-tab-title">{item.title}</span>
                {item.dirty && (
                  <>
                    <span className="next-tab-dirty" aria-hidden="true" />
                    <span className="sr-only">{t('frame.next.tabs.unsaved')}</span>
                  </>
                )}
              </button>
              {item.closable && (
                <button
                  type="button"
                  className="next-tab-close icon-btn"
                  aria-label={t('frame.next.tabs.close', { name: item.title })}
                  tabIndex={active ? 0 : -1}
                  data-press={pressValue('close', item.key)}
                  onClick={(event) => closeByPointer(event, item)}
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    {actions && <div className="next-tabbar-actions">{actions}</div>}
    </div>
  );
}
