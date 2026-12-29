import { useTranslation } from 'react-i18next';
import { findPaneByTab, listPanes, type DropZone, type PaneNode } from '../../../../hooks/paneLayoutTree';
import { usePaneRects } from '../../../../hooks/usePaneRects';
import ContextMenu, { useContextMenu } from '../../../ContextMenu';
import { Icon, type IconName } from '../../../ui/Icon';
import { SplitLayout } from '../../../workspace/SplitLayout';
import { panelDomId } from './domIds';
import { focusWhenUsable } from './focusWhenUsable';
import NextTabBar from './NextTabBar';
import { MIN_PANE_PX, paneView } from './paneView';
import TabHost from './TabHost';
import type { Side } from './tabsState';
import { useContainerWidth } from './useContainerWidth';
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

/** The tabs in one pane, or two side by side: a row of tabs for each, and their content laid over them. */
export default function TabPanes({ tabs }: { tabs: NextTabs }) {
  const { t } = useTranslation('workspace');
  const rects = usePaneRects();
  const width = useContainerWidth(rects.containerRef);
  const view = paneView(tabs.layout, tabs.items.map((item) => item.key), tabs.activeId, width);
  const drawnPanes = listPanes(view.root);
  const panes = listPanes(tabs.layout.root);
  const isSplit = panes.length > 1;
  const { drag, start, end } = useTabDrag();
  const { menu, showAt, hide } = useContextMenu();
  const follow = useTabFocus(tabs.layout.root, view.root, view.focusedPaneId);

  const sideOf = (key: string): Side => (panes[0].tabIds.includes(key) ? 'left' : 'right');
  const canMove = (key: string, side: Side): boolean => {
    if (view.isNarrow) return false;
    return isSplit ? sideOf(key) !== side : side === 'right' && tabs.items.length > 1;
  };
  const moveTo = (key: string, side: Side, index?: number) => {
    follow.moved(key);
    tabs.moveTo(key, side, index);
  };
  /** `rowIndex` is the place in the row on screen; a narrow one holds both panes, and a tab stays in its own. */
  const reorder = (key: string, rowIndex: number) => {
    const pane = findPaneByTab(tabs.layout.root, key)!;
    const to = view.isNarrow && isSplit && pane.id === panes[1].id ? rowIndex - panes[0].tabIds.length : rowIndex;
    if (to === pane.tabIds.indexOf(key) || to < 0 || to >= pane.tabIds.length) return;
    follow.moved(key);
    tabs.move(key, to);
  };

  const onDrop = (paneId: string, zone: DropZone, index?: number) => {
    if (!drag) return;
    const key = drag.tabId;
    end();
    const target = drawnPanes.find((pane) => pane.id === paneId)!;
    // An edge is offered only while there is one pane, and splits it on that side.
    if (zone === 'left' || zone === 'right') {
      moveTo(key, zone);
    } else if (!target.tabIds.includes(key)) {
      moveTo(key, sideOf(target.tabIds[0]), index);
    } else if (index !== undefined) {
      // `index` counts the dragged tab where it still is.
      reorder(key, index > target.tabIds.indexOf(key) ? index - 1 : index);
    }
  };

  const openMenu = (key: string, x: number, y: number) => {
    const item = (side: Side, label: string) => ({
      label,
      disabled: !canMove(key, side),
      title: view.isNarrow ? t('frame.next.tabs.narrow') : undefined,
      onClick: () => moveTo(key, side),
    });
    showAt(x, y, [item('right', t('frame.next.tabs.moveRight')), item('left', t('frame.next.tabs.moveLeft'))]);
  };

  const rowAction = (pane: PaneNode) => {
    const narrow = view.isNarrow ? t('frame.next.tabs.narrow') : null;
    if (!isSplit) {
      const reason = narrow ?? (tabs.items.length < 2 ? t('frame.next.tabs.needTwo') : null);
      return <RowAction icon="split-h" label={t('frame.next.tabs.splitRight')} disabledReason={reason} onClick={() => moveTo(tabs.activeId!, 'right')} />;
    }
    if (pane.id !== drawnPanes[drawnPanes.length - 1].id) return null;
    const merge = () => {
      follow.moved(tabs.activeId!);
      tabs.merge();
    };
    return <RowAction icon="merge" label={t('frame.next.tabs.unsplit')} disabledReason={narrow} onClick={merge} />;
  };

  const rowLabel = (pane: PaneNode): string => {
    if (drawnPanes.length < 2) return t('frame.next.tabs.label');
    return pane.id === drawnPanes[0].id ? t('frame.next.tabs.leftLabel') : t('frame.next.tabs.rightLabel');
  };

  const enter = (key: string) => {
    tabs.select(key);
    focusWhenUsable(() => document.getElementById(panelDomId(key)));
  };

  const dropZones: DropZone[] = !isSplit && !view.isNarrow && tabs.items.length > 1 ? ['tabbar', 'center', 'left', 'right'] : ['tabbar', 'center'];

  return (
    <div className="next-tab-split" ref={rects.containerRef}>
      <SplitLayout
        root={view.root}
        focusedPaneId={view.focusedPaneId}
        drag={drag}
        minPanePx={MIN_PANE_PX}
        dropZones={dropZones}
        splitterLabel={t('frame.next.tabs.splitter')}
        onFocusPane={tabs.focusPane}
        onResize={tabs.resize}
        onDrop={onDrop}
        onPaneBodyRef={rects.onPaneBodyRef}
        renderPaneBar={(pane) => (
          <NextTabBar
            items={pane.tabIds.map((key) => tabs.items.find((item) => item.key === key)!)}
            activeId={pane.activeTabId}
            label={rowLabel(pane)}
            actions={rowAction(pane)}
            onSelect={tabs.select}
            onEnter={enter}
            onClose={(key) => {
              follow.closed(key, pane.id);
              tabs.close(key);
            }}
            onMove={reorder}
            onMenu={openMenu}
            onDragStart={(key) => start({ tabId: key, fromPaneId: pane.id })}
            onDragEnd={end}
            onFocus={() => tabs.focusPane(pane.id)}
          />
        )}
      />
      <TabHost tabs={tabs} panes={drawnPanes} rects={rects.rects} isDragging={drag !== null} />
      {menu && <ContextMenu menu={menu} onClose={hide} />}
    </div>
  );
}
