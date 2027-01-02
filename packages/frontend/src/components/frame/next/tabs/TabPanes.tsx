import { useCallback, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { findPaneByTab, listPanes, type DropZone, type PaneNode } from '../../../../hooks/paneLayoutTree';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import { usePaneRects } from '../../../../hooks/usePaneRects';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../../../ContextMenu';
import { Icon, type IconName } from '../../../ui/Icon';
import { hasBackBar } from '../mobile/destinations';
import MobileBackBar from '../mobile/MobileBackBar';
import { SplitLayout } from '../../../workspace/SplitLayout';
import { panelDomId } from './domIds';
import { kindFor } from './tabKinds';
import { focusWhenUsable } from './focusWhenUsable';
import NextTabBar from './NextTabBar';
import { MIN_PANE_HEIGHT_PX, MIN_PANE_PX, paneView } from './paneView';
import TabHost from './TabHost';
import TabListSheet from './TabListSheet';
import { TabSwitcherContext } from './tabSwitcherContext';
import { neighborPane, type Side } from './tabsState';
import { useContainerSize } from './useContainerSize';
import type { NextTabs } from './useNextTabs';
import { useTabDrag } from './useTabDrag';
import { useTabFocus } from './useTabFocus';
import './nextTabs.css';

function RowAction({ icon, label, disabledReason, onClick }: { icon: IconName; label: string; disabledReason: string | null; onClick: () => void }) {
  return (
    <button type="button" className="next-tab-action icon-btn" aria-label={label} title={disabledReason ?? label} disabled={disabledReason !== null} onClick={onClick}>
      <Icon name={icon} size={16} />
    </button>
  );
}

const EDGES: Record<'row' | 'col', Side[]> = { row: ['left', 'right'], col: ['top', 'bottom'] };
/** The sides a tab can be split off to: the others only take it back to a pane that is there. */
const SPLIT_LABELS: Partial<Record<Side, string>> = { right: 'frame.next.tabs.menuSplitRight', bottom: 'frame.next.tabs.menuSplitDown' };
const SPLIT_ICONS: Partial<Record<Side, IconName>> = { right: 'split-h', bottom: 'split-v' };
const MOVE_LABELS: Record<Side, string> = {
  right: 'frame.next.tabs.moveRight',
  left: 'frame.next.tabs.moveLeft',
  bottom: 'frame.next.tabs.moveDown',
  top: 'frame.next.tabs.moveUp',
};
const MENU_ORDER: Side[] = ['right', 'bottom', 'left', 'top'];

interface TabPanesProps {
  tabs: NextTabs;
  /** Set for tabs inside a tab: what keeps their ids apart, and whether the tab around them is seen. */
  nested?: { scope: string; isVisible: boolean };
  /**
   * At the end of every pane's row, before the buttons that split and merge so that those stay where they are (a narrow
   * screen: after them); `isNarrow`: the panes are shown as one.
   */
  rowEnd?: (pane: PaneNode, isNarrow: boolean) => ReactNode;
  /** Right after the last tab of every pane's row. */
  afterTabs?: (paneId: string, isNarrow: boolean) => ReactNode;
  /** A global page stands over the tabs: none of them is seen. */
  covered?: boolean;
}

/** The tabs in one pane or several: a row of tabs for each, and their content laid over them. */
export default function TabPanes({ tabs, nested, rowEnd, afterTabs, covered }: TabPanesProps) {
  const { t } = useTranslation('workspace');
  const rects = usePaneRects();
  const size = useContainerSize(rects.containerRef);
  tabs.measured(size);
  const scope = nested?.scope ?? '';
  const view = paneView(tabs.layout, tabs.items.map((item) => item.key), tabs.activeId, size);
  const drawnPanes = listPanes(view.root);
  const panes = listPanes(tabs.layout.root);
  const isSplit = panes.length > 1;
  const { drag, start, end } = useTabDrag();
  const { menu, showAt, hide } = useContextMenu();
  const isMobile = useIsMobile();
  // The tabs inside a tab always have a row. A narrow screen has none of the screen's tabs; elsewhere one of those that
  // cannot be closed is not a choice, and is drawn without a row.
  const hasRow = nested !== undefined || (!isMobile && (tabs.items.length > 1 || tabs.items.some((item) => item.closable)));
  const listOpener = useRef<() => void>(undefined);
  const openList = useCallback(() => listOpener.current?.(), []);
  const follow = useTabFocus(tabs.layout.root, view.root, view.focusedPaneId, scope);
  const sides = tabs.dirs.flatMap((dir) => EDGES[dir]);

  const canMove = (key: string, side: Side): boolean => !view.isNarrow && tabs.canMove(key, side);
  const moveTo = (key: string, side: Side) => {
    follow.moved(key);
    tabs.moveTo(key, side);
  };
  /** `rowIndex` is the place in the row on screen; a narrow one holds all panes, and a tab stays in its own. */
  const reorder = (key: string, rowIndex: number) => {
    const pane = findPaneByTab(tabs.layout.root, key)!;
    const before = view.isNarrow ? panes.slice(0, panes.findIndex((p) => p.id === pane.id)).reduce((sum, p) => sum + p.tabIds.length, 0) : 0;
    const to = rowIndex - before;
    if (to === pane.tabIds.indexOf(key) || to < 0 || to >= pane.tabIds.length) return;
    follow.moved(key);
    tabs.move(key, to);
  };

  /** The place a step away from the tab in its own pane; undefined past either end. */
  const stepped = (key: string, step: -1 | 1): number | undefined => {
    const { tabIds } = findPaneByTab(tabs.layout.root, key)!;
    const to = tabIds.indexOf(key) + step;
    return to >= 0 && to < tabIds.length ? to : undefined;
  };

  const onDrop = (paneId: string, zone: DropZone, index?: number) => {
    if (!drag) return;
    const key = drag.tabId;
    end();
    const target = drawnPanes.find((pane) => pane.id === paneId)!;
    // Only the edges that can be split on are offered.
    if (zone !== 'tabbar' && zone !== 'center') {
      follow.moved(key);
      tabs.split(key, paneId, zone);
    } else if (!target.tabIds.includes(key)) {
      follow.moved(key);
      tabs.moveToPane(key, paneId, index);
    } else if (index !== undefined) {
      // `index` counts the dragged tab where it still is.
      reorder(key, index > target.tabIds.indexOf(key) ? index - 1 : index);
    }
  };

  /** Why a tab cannot go to that side; null when it can. */
  const moveRefusal = (key: string, side: Side): string | null => (view.isNarrow ? t('frame.next.tabs.narrow')
    : tabs.items.length < 2 ? t('frame.next.tabs.needTwo')
      : !tabs.canMove(key, side) ? t('frame.next.tabs.noRoom') : null);

  const menuMove = (key: string, side: Side): ContextMenuItem[] => {
    const paneId = findPaneByTab(tabs.layout.root, key)!.id;
    const splits = !neighborPane(tabs.layout.root, paneId, side) ? SPLIT_LABELS[side] : undefined;
    // With no pane on that side and none to be made there, there is nothing to offer.
    if (!SPLIT_LABELS[side] && !canMove(key, side)) return [];
    const refusal = moveRefusal(key, side);
    return [{
      label: t(splits ?? MOVE_LABELS[side]),
      icon: <Icon name={SPLIT_ICONS[side] ?? (side === 'left' ? 'arrow-left' : 'arrow-up')} size={14} />,
      disabled: refusal !== null,
      title: refusal ?? undefined,
      onClick: () => moveTo(key, side),
    }];
  };

  const openMenu = (key: string, x: number, y: number) => {
    const { closable, endLabel } = tabs.items.find((item) => item.key === key)!;
    // The row as it is on screen.
    const pane = findPaneByTab(view.root, key)!;
    const others = pane.tabIds.filter((other) => other !== key && tabs.items.find((item) => item.key === other)!.closable);
    const closing: ContextMenuItem[] = [
      ...(closable ? [{ label: t('frame.next.tabs.menuClose'), icon: <Icon name="close" size={14} />, onClick: () => closeIn(key, pane.id) }] : []),
      {
        label: t('frame.next.tabs.closeOthers'),
        disabled: others.length === 0,
        // The keyboard is asked to the tab only once the others do go: the person may refuse.
        onClick: () => tabs.closeOthers(key, others, (removeNow) => {
          follow.moved(key);
          removeNow();
        }),
      },
    ];
    const moves = MENU_ORDER.filter((side) => sides.includes(side)).flatMap((side) => menuMove(key, side));
    const end = endLabel === null ? [] : [
      { label: '', separator: true, onClick: () => {} },
      {
        label: endLabel,
        danger: true,
        onClick: () => {
          follow.closed(key, pane.id);
          tabs.end(key);
        },
      },
    ];
    showAt(x, y, [...closing, ...moves, ...end]);
  };

  const splitAction = (side: Side, icon: IconName, label: string) => (
    <RowAction icon={icon} label={label} disabledReason={moveRefusal(tabs.activeId!, side)} onClick={() => moveTo(tabs.activeId!, side)} />
  );

  const rowAction = (pane: PaneNode) => {
    // A narrow screen has no room for buttons that cannot be used.
    if (isMobile && view.isNarrow) return null;
    // Inside a tab, one tab has nothing to be split from.
    if (nested && tabs.items.length < 2) return null;
    if (!isSplit) {
      return (
        <>
          {splitAction('right', 'split-h', t('frame.next.tabs.splitRight'))}
          {tabs.dirs.includes('col') && splitAction('bottom', 'split-v', t('frame.next.tabs.splitDown'))}
        </>
      );
    }
    if (pane.id !== drawnPanes[drawnPanes.length - 1].id) return null;
    const merge = () => {
      follow.moved(tabs.activeId!);
      tabs.merge();
    };
    return <RowAction icon="merge" label={t('frame.next.tabs.unsplit')} disabledReason={view.isNarrow ? t('frame.next.tabs.narrow') : null} onClick={merge} />;
  };

  const rowLabel = (pane: PaneNode): string => {
    if (drawnPanes.length < 2) return t('frame.next.tabs.label');
    const index = drawnPanes.findIndex((p) => p.id === pane.id);
    if (drawnPanes.length === 2 && view.root.type === 'split' && view.root.dir === 'row') {
      return index === 0 ? t('frame.next.tabs.leftLabel') : t('frame.next.tabs.rightLabel');
    }
    return t('frame.next.tabs.paneLabel', { n: index + 1 });
  };

  /** Null with nothing to show: the row then keeps no place for it. */
  const endOfRow = (pane: PaneNode) => {
    const listsTabs = isMobile && tabs.items.length > 1 && pane.id === drawnPanes[drawnPanes.length - 1].id;
    const actions = rowAction(pane);
    const list = listsTabs && <RowAction icon="windows" label={t('frame.next.mobile.tabs.open')} disabledReason={null} onClick={openList} />;
    const end = rowEnd?.(pane, view.isNarrow);
    if (!actions && !list && !end) return null;
    // The same places in the page whether there is something in them or not: a button keeps its element.
    return isMobile ? <>{actions}{list}{end}</> : <>{end}{actions}</>;
  };

  const backBar = (pane: PaneNode) => {
    const item = tabs.items.find((i) => i.key === pane.activeTabId);
    if (!item || !hasBackBar(item.tab, item.hidesRow)) return null;
    const { key, title, closable, endLabel, tab } = item;
    const toList = tab.status === 'ok' && kindFor(tab).closesToList === true;
    return (
      <MobileBackBar
        title={title}
        onClose={closable ? (through) => tabs.close(key, through) : undefined}
        leavesTo={toList ? 'list' : tab.no}
        end={endLabel === null ? undefined : { label: endLabel, onEnd: () => tabs.end(key) }}
      />
    );
  };

  const closeIn = (key: string, paneId: string) => {
    follow.closed(key, paneId);
    tabs.close(key);
  };

  const enter = (key: string) => {
    tabs.select(key);
    focusWhenUsable(() => document.getElementById(panelDomId(scope, key)));
  };

  const dropZones = (paneId: string): DropZone[] => [
    'tabbar',
    'center',
    ...(drag && !view.isNarrow ? sides.filter((side) => tabs.canSplit(drag.tabId, paneId, side)) : []),
  ];

  return (
    <div className={view.isNarrow ? 'next-tab-split is-narrow' : 'next-tab-split'} ref={rects.containerRef}>
      <SplitLayout
        root={view.root}
        focusedPaneId={view.focusedPaneId}
        drag={drag}
        minPanePx={MIN_PANE_PX}
        minPaneHeightPx={MIN_PANE_HEIGHT_PX}
        dropZones={dropZones}
        splitterLabel={t('frame.next.tabs.splitter')}
        onFocusPane={tabs.focusPane}
        onResize={tabs.resize}
        onDrop={onDrop}
        onPaneBodyRef={rects.onPaneBodyRef}
        renderPaneBar={(pane) => (isMobile && !nested ? backBar(pane) : hasRow && (
          <NextTabBar
            scope={scope}
            items={pane.tabIds.map((key) => tabs.items.find((item) => item.key === key)!)}
            activeId={pane.activeTabId}
            label={rowLabel(pane)}
            afterTabs={afterTabs?.(pane.id, view.isNarrow)}
            actions={endOfRow(pane)}
            onSelect={tabs.select}
            onEnter={enter}
            onClose={(key) => closeIn(key, pane.id)}
            onMove={reorder}
            onMenu={openMenu}
            onDragStart={(key) => start({ tabId: key, fromPaneId: pane.id })}
            onDragEnd={end}
            onFocus={() => tabs.focusPane(pane.id)}
          />
        ))}
      />
      <TabSwitcherContext.Provider value={openList}>
        <TabHost tabs={tabs} panes={drawnPanes} rects={rects.rects} isDragging={drag !== null} scope={scope} hasRow={hasRow} nested={nested} covered={covered} />
      </TabSwitcherContext.Provider>
      {isMobile && (nested?.isVisible ?? true) && (
        <TabListSheet
          scope={scope}
          items={tabs.items}
          activeId={tabs.activeId}
          onSelect={tabs.select}
          onClose={tabs.close}
          canMove={(key, step) => stepped(key, step) !== undefined}
          onMove={(key, step) => tabs.move(key, stepped(key, step)!)}
          openerRef={listOpener}
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={hide} />}
    </div>
  );
}
