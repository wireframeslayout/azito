import { useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../ContextMenu';
import type { OpenPlace, OpenTab } from '../frame/next/tabs/tabTypes';
import { ActionSheet } from '../ui/ActionSheet';
import { Icon } from '../ui/Icon';
import { blockedKey } from './batchBlocked';
import type { PlusItem, PlusPickerProps } from './plusItems';
import type { ThreadDetail } from './threadTypes';

const PLACES: readonly OpenPlace[] = ['here', 'right', 'down'];

interface PlusMenuProps {
  items: readonly PlusItem[];
  thread: ThreadDetail;
  open: OpenTab<OpenPlace>;
  canOpen: (place: OpenPlace) => boolean;
  /** The panes are shown as one: nothing can be put beside or under. */
  isNarrow: boolean;
  /** Told before the menu opens: the pane of this button is the one a tab goes to. */
  onPress?: () => void;
  className: string;
}

/** "+": what can be opened in a thread, and where. A narrow screen has a sheet, which opens in the tabs of the pane. */
export default function PlusMenu({ items, thread, open, canOpen, isNarrow, onPress, className }: PlusMenuProps) {
  const { t } = useTranslation('workspace');
  const isMobile = useIsMobile();
  const ref = useRef<HTMLButtonElement>(null);
  const { menu, showAt, hide } = useContextMenu();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [chosen, setChosen] = useState<OpenPlace>('here');
  const [picking, setPicking] = useState<{ Picker: ComponentType<PlusPickerProps>; place: OpenPlace } | null>(null);
  const label = t('thread.addTab');

  const blocked = (place: OpenPlace): string | undefined => {
    if (place === 'here') return undefined;
    if (isNarrow) return t('frame.next.tabs.narrow');
    return canOpen(place) ? undefined : t('frame.next.tabs.noRoom');
  };
  // What was chosen may have stopped being possible since.
  const place = blocked(chosen) === undefined ? chosen : 'here';
  const rows = (at: OpenPlace): ContextMenuItem[] => items.map((item) => {
    const held = item.startsRun === true && thread.batch?.held === true;
    return {
      label: held ? t(blockedKey(thread.batch!.state), { action: t(item.labelKey) }) : t(item.labelKey),
      icon: <Icon name={item.icon} size={16} />,
      disabled: held,
      onClick: () => {
        if ('Picker' in item) setPicking({ Picker: item.Picker, place: at });
        else item.run({ thread, open, place: at });
      },
    };
  });

  const toggle = () => {
    const button = ref.current!;
    if (menu) {
      hide();
      return;
    }
    onPress?.();
    // Not focused by a click everywhere; closing the menu gives the focus back to it.
    button.focus();
    if (isMobile) {
      setSheetOpen(true);
      return;
    }
    setChosen('here');
    const rect = button.getBoundingClientRect();
    showAt(rect.left, rect.bottom + 4, [], { label, anchor: button });
  };

  const places = (
    <div className="thread-plus-place" role="group" aria-label={t('thread.place.label')}>
      <span aria-hidden="true">{t('thread.place.label')}</span>
      <div className="thread-plus-place-track" role="none">
        {PLACES.map((option) => {
          const reason = blocked(option);
          return (
            <button
              key={option}
              type="button"
              data-menu-item
              role="menuitemradio"
              aria-checked={option === place}
              tabIndex={-1}
              disabled={reason !== undefined}
              title={reason}
              className="thread-plus-place-option"
              onClick={() => setChosen(option)}
            >
              {t(`thread.place.${option}`)}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={className}
        data-thread-plus={thread.id}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu !== null || sheetOpen}
        onClick={toggle}
      >
        <Icon name="plus" size={16} />
      </button>
      {/* Made at every render, so that the rows open where is chosen now. */}
      {menu && <ContextMenu menu={{ ...menu, items: rows(place), header: label, footer: places }} onClose={hide} />}
      {picking && <picking.Picker thread={thread} open={open} place={picking.place} onClose={() => setPicking(null)} />}
      {isMobile && <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label} items={rows('here')} />}
    </>
  );
}
