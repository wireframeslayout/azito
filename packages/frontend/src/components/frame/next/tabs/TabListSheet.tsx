import { useEffect, useRef, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import { ListRow, ListRowGroup } from '../../../ui/ListRow';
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
  /** Filled with what opens the sheet: the row of tabs and the content ask for it. */
  openerRef: MutableRefObject<(() => void) | undefined>;
}

/** The tabs of one set as a list, on a narrow screen. */
export default function TabListSheet({ scope, items, activeId, onSelect, onClose, openerRef }: TabListSheetProps) {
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

  const choose = (key: string) => {
    onSelect(key);
    closeSheetThen(() => focusWhenUsable(() => document.getElementById(tabDomId(scope, key))));
  };

  return (
    <BottomSheet open={open} onClose={closeSheet} label={t('frame.next.mobile.tabs.title')} holdsHeightWhilePressed>
      <div
        ref={list}
        tabIndex={-1}
        className="next-tab-list"
        data-mobile-layer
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
              rightActions={item.closable && (
                <IconButton
                  type="button"
                  aria-label={t('frame.next.tabs.close', { name: item.title })}
                  data-press={pressValue('close', item.key)}
                  onClick={() => onClose(item.key)}
                >
                  <Icon name="close" size={14} />
                </IconButton>
              )}
            />
          ))}
        </ListRowGroup>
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
