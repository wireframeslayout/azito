import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import { ListRow, ListRowGroup } from '../../../ui/ListRow';
import { MenuButton } from '../../../ui/MenuButton';
import { tabsSheet } from '../mobile/mobileLayers';
import { useMobileLayers } from '../mobile/useMobileLayers';
import { tabDomId } from './domIds';
import { focusWhenUsable } from './focusWhenUsable';
import type { TabItem } from './useNextTabs';

interface TabListSheetProps {
  /** See `tabDomId`; also what tells the sheets of two sets apart. */
  scope: string;
  items: TabItem[];
  activeId: string | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  /** Whether the tab has a neighbour that way in its pane. */
  canMove: (key: string, step: -1 | 1) => boolean;
  onMove: (key: string, step: -1 | 1) => void;
  /** Filled with what opens the sheet: the row of tabs and the content ask for it. */
  openerRef: MutableRefObject<(() => void) | undefined>;
}

/** The tabs of one set as a list, on a narrow screen. */
export default function TabListSheet({ scope, items, activeId, onSelect, onClose, canMove, onMove, openerRef }: TabListSheetProps) {
  const { t } = useTranslation('workspace');
  const { sheet, openSheet, closeSheet, closeSheetThen, showList } = useMobileLayers();
  const name = tabsSheet(scope);
    // A row goes as a tab is closed, and titles change: a click is taken only if the press began on the same row.
  const guard = usePressGuard(() => {});
  const list = useRef<HTMLDivElement>(null);
  const open = sheet === name;

  // The row that was closed took the keyboard with it: it stays in the sheet.
  const count = useRef(items.length);
  useEffect(() => {
    const fewer = items.length < count.current;
    count.current = items.length;
    if (fewer && open && !list.current?.contains(document.activeElement)) list.current?.focus({ preventScroll: true });
  }, [items.length, open]);

  useEffect(() => {
    openerRef.current = () => openSheet(name);
    return () => { openerRef.current = undefined; };
  });

  // Selected once the sheet has left the history: the entry of the tab is not one of the sheet.
  const choose = (key: string) => closeSheetThen(() => {
    onSelect(key);
    focusWhenUsable(() => document.getElementById(tabDomId(scope, key)));
  });

  // Where the moved tab is now, told to a screen reader; its menu takes the keyboard again once the rows are drawn.
  const [moved, setMoved] = useState<{ key: string; at: number } | null>(null);
  const move = (key: string, step: -1 | 1) => {
    onMove(key, step);
    setMoved({ key, at: items.findIndex((item) => item.key === key) + step + 1 });
  };
  useEffect(() => {
    if (moved) list.current?.querySelector<HTMLElement>(`[data-row-menu="${CSS.escape(moved.key)}"] button`)?.focus({ preventScroll: true });
  }, [moved]);
  useEffect(() => { if (!open) setMoved(null); }, [open]);
  const movedItem = moved && items.find((item) => item.key === moved.key);

  return (
    <BottomSheet open={open} onClose={closeSheet} label={t('frame.next.mobile.tabs.title')} holdsHeightWhilePressed hasOwnHistory>
      <div
        ref={list}
        tabIndex={-1}
        className="next-tab-list"
        {...guard.handlers}
      >
        <h2 className="next-tab-list-title">{t('frame.next.mobile.tabs.title')}</h2>
        <ListRowGroup>
          {items.map((item) => (
            <ListRow
              key={item.key}
              iconTone="plain"
              icon={<span style={{ display: 'inline-flex', color: item.icon.color }}><Icon name={item.icon.name} size={16} /></span>}
              title={item.title}
              description={item.dirty ? t('frame.next.tabs.unsaved') : undefined}
              selected={item.key === activeId}
              onClick={() => choose(item.key)}
              buttonProps={{ 'data-press': pressValue('tab', item.key), 'aria-current': item.key === activeId ? 'true' : undefined }}
              rightActions={(
                <>
                  {items.length > 1 && (
                    <span className="next-tab-list-menu" data-press={pressValue('menu', item.key)} data-row-menu={item.key}>
                      <MenuButton
                        label={t('frame.next.mobile.tabs.menu', { name: item.title })}
                        className="icon-btn"
                        items={([[-1, 'movePrevious'], [1, 'moveNext']] as const).map(([step, label]) => ({
                          label: t(`frame.next.mobile.tabs.${label}`),
                          disabled: !canMove(item.key, step),
                          onClick: () => move(item.key, step),
                        }))}
                      >
                        <Icon name="more" size={16} />
                      </MenuButton>
                    </span>
                  )}
                  {item.closable && (
                    <IconButton
                      type="button"
                      aria-label={t('frame.next.tabs.close', { name: item.title })}
                      data-press={pressValue('close', item.key)}
                      onClick={() => onClose(item.key)}
                    >
                      <Icon name="close" size={14} />
                    </IconButton>
                  )}
                </>
              )}
            />
          ))}
        </ListRowGroup>
        <div className="sr-only" role="status">
          {movedItem ? t('frame.next.mobile.tabs.moved', { name: movedItem.title, at: moved.at, total: items.length }) : ''}
        </div>
        <div className="next-tab-list-foot">
          <Button onClick={() => closeSheetThen(showList)}>
            <Icon name="transcript" size={14} />
            {t('frame.next.mobile.tabs.threadList')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}
