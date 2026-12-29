import { useEffect, useRef, type DragEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useTabStripScrolling } from '../../../../hooks/useTabStripScrolling';
import { Icon } from '../../../ui/Icon';
import { panelDomId, tabDomId } from './domIds';
import { focusWhenUsable } from './focusWhenUsable';
import type { TabItem } from './useNextTabs';
import './nextTabs.css';

interface NextTabBarProps {
  items: TabItem[];
  activeId: string | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onMove: (key: string, toIndex: number) => void;
}

/** The row of tabs: arrows move between them, Enter opens one, Delete closes it, Alt+Shift+arrows reorder. */
export default function NextTabBar({ items, activeId, onSelect, onClose, onMove }: NextTabBarProps) {
  const { t } = useTranslation('workspace');
  const { attachRef, elRef } = useTabStripScrolling(activeId);
  const dragged = useRef<string | null>(null);
  /** What the keyboard is to get back once the row has changed: a moved tab, or the selected one after a close. */
  const refocus = useRef<{ moved: string } | { closed: string } | null>(null);
  const findTab = (key: string) => elRef.current?.querySelector<HTMLElement>(`[id="${tabDomId(key)}"]`);
  const focusTab = (key: string) => findTab(key)?.focus();
  const order = items.map((item) => item.key).join('\n');

  useEffect(() => {
    const wanted = refocus.current;
    if (!wanted) return;
    if ('moved' in wanted) focusTab(wanted.moved);
    else if (items.some((item) => item.key === wanted.closed)) return; // still being asked about
    else if (activeId) focusWhenUsable(() => findTab(activeId));
    refocus.current = null;
    // Run when the row changes, not on every render.
  }, [order, activeId]);

  const close = (key: string) => {
    refocus.current = { closed: key };
    onClose(key);
  };

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const { key } = items[index];
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (step !== 0 && event.altKey && event.shiftKey) {
      // Past an end nothing moves, and a focus still owed would be paid at the next change of selection.
      if (items[index + step]) {
        refocus.current = { moved: key };
        onMove(key, index + step);
      }
    } else if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    } else if (step !== 0) {
      focusTab(items[(index + step + items.length) % items.length].key);
    } else if (event.key === 'Home' || event.key === 'End') {
      focusTab(items[event.key === 'Home' ? 0 : items.length - 1].key);
    } else if (event.key === 'Delete') {
      close(key);
    } else {
      return;
    }
    event.preventDefault();
  };

  const onDrop = (event: DragEvent, index: number) => {
    if (dragged.current === null) return;
    event.preventDefault();
    onMove(dragged.current, index);
    dragged.current = null;
  };

  return (
    <div className="next-tabs" role="tablist" aria-label={t('frame.next.tabs.label')} ref={attachRef}>
      {items.map((item, index) => {
        const active = item.key === activeId;
        return (
          <div
            key={item.key}
            role="presentation"
            className={active ? 'next-tab is-active' : 'next-tab'}
            data-tab-id={item.key}
            draggable
            onDragStart={(event) => {
              dragged.current = item.key;
              event.dataTransfer.setData('text/plain', item.title);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(event) => { if (dragged.current !== null) event.preventDefault(); }}
            onDrop={(event) => onDrop(event, index)}
            onDragEnd={() => { dragged.current = null; }}
          >
            <button
              type="button"
              role="tab"
              id={tabDomId(item.key)}
              className="next-tab-select"
              aria-selected={active}
              aria-controls={active ? panelDomId(item.key) : undefined}
              aria-keyshortcuts="Delete Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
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
            <button
              type="button"
              className="next-tab-close icon-btn"
              aria-label={t('frame.next.tabs.close', { name: item.title })}
              tabIndex={active ? 0 : -1}
              onClick={() => close(item.key)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
