import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { findPaneByTab, type PaneNode } from '../../../../hooks/paneLayoutTree';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import type { PaneRect, PaneRectMap } from '../../../../hooks/usePaneRects';
import { FrameErrorBoundary } from '../../FrameErrorBoundary';
import { panelDomId, tabDomId } from './domIds';
import type { NextTabs, TabItem } from './useNextTabs';
import UnknownTab from './UnknownTab';

/**
 * The keys of the tabs drawn so far, oldest first. A tab is drawn when first shown and kept until closed, so that an
 * edit survives a visit elsewhere; the order never changes, so reordering a row does not move an editor in the page.
 */
function useDrawnTabs(items: TabItem[], shown: string[]): string[] {
  const [drawn, setDrawn] = useState<string[]>([]);
  const kept = drawn.filter((key) => items.some((item) => item.key === key));
  kept.push(...shown.filter((key) => !kept.includes(key)));
  if (kept.length !== drawn.length || kept.some((key, i) => key !== drawn[i])) setDrawn(kept);
  return kept;
}

/** How many of the tabs last shown a phone still draws; the others are kept as they are, and not drawn. */
const DRAWN_ON_PHONE = 3;

/** The keys of the tabs that are kept, the most recently shown first. */
function useRecentlyShown(shown: string[], kept: string[]): string[] {
  const recent = useRef<string[]>([]);
  recent.current = [...shown, ...recent.current.filter((key) => !shown.includes(key) && kept.includes(key))];
  return recent.current;
}

/**
 * Where each tab was last put. A pane not measured yet, or hidden with the screen, keeps the tab at that size: at none,
 * its scroll position would be lost.
 */
function useLastRects(): (key: string, rect: PaneRect | undefined) => PaneRect | undefined {
  const last = useRef(new Map<string, PaneRect>());
  return (key, rect) => {
    if (rect && rect.width > 0 && rect.height > 0) last.current.set(key, rect);
    return last.current.get(key);
  };
}

/** In place of content that could not be drawn. Its edit is gone with it, and nobody is looking at it. */
function TabFailure({ item, tabs }: { item: TabItem; tabs: NextTabs }) {
  const { t } = useTranslation('workspace');
  const [lostEdit] = useState(item.dirty);
  const { key } = item;
  const { setDirty, setFailed } = tabs;
  useEffect(() => {
    setDirty(key, false);
    setFailed(key, true);
    return () => setFailed(key, false);
  }, [key, setDirty, setFailed]);
  return (
    <div role="alert">
      <UnknownTab
        message={t('frame.next.tabs.renderFailed')}
        detail={lostEdit ? t('frame.next.tabs.editLost') : undefined}
        onClose={item.closable ? () => tabs.close(key) : undefined}
      />
    </div>
  );
}

function TabContent({ item, isVisible, tabs }: { item: TabItem; isVisible: boolean; tabs: NextTabs }) {
  const { t } = useTranslation('workspace');
  const { tab, key } = item;
  const close = () => tabs.close(key);
  const { Body } = item;
  if (tab.status === 'unknown' || !Body) return <UnknownTab message={t('frame.next.tabs.cannotOpen')} onClose={close} />;
  return (
    <FrameErrorBoundary fallback={<TabFailure item={item} tabs={tabs} />}>
      <Body
        data={tab.data}
        isVisible={isVisible}
        open={tabs.open}
        close={close}
        closeThrough={(through) => tabs.close(key, through)}
        replace={(kind, data, title) => tabs.replace(key, kind, data, title)}
        setData={(data) => tabs.setData(key, data)}
        setTitle={(title) => tabs.setTitle(key, title)}
        setDirty={(dirty, names) => tabs.setDirty(key, dirty, names)}
        setHidesRow={(hides) => tabs.setHidesRow(key, hides)}
        setWatched={(id) => tabs.setWatched(key, id)}
      />
    </FrameErrorBoundary>
  );
}

interface TabHostProps {
  tabs: NextTabs;
  /** The panes on screen: each shows its selected tab. */
  panes: PaneNode[];
  rects: PaneRectMap;
  isDragging: boolean;
  /** See `tabDomId`. */
  scope: string;
  /** Whether a row of tabs names the panels. */
  hasRow: boolean;
  /** Set for tabs inside a tab: whether that one is seen. */
  nested?: { isVisible: boolean };
  /** A global page stands over the tabs: none of them is seen. */
  covered?: boolean;
}

/** The content of the tabs, laid over the panes: it stays where it is in the page when a tab changes pane. */
export default function TabHost({ tabs, panes, rects, isDragging, scope, hasRow, nested, covered = false }: TabHostProps) {
  const shown = panes.flatMap((pane) => (pane.activeTabId === null ? [] : [pane.activeTabId]));
  const drawn = useDrawnTabs(tabs.items, shown);
  const lastRect = useLastRects();
  const narrow = useIsMobile();
  const recent = useRecentlyShown(shown, drawn).slice(0, DRAWN_ON_PHONE);
  const touch = (key: string) => {
    const pane = findPaneByTab(tabs.layout.root, key);
    if (pane) tabs.focusPane(pane.id);
  };
  return (
    <div className={isDragging ? 'next-tab-panels is-dragging' : 'next-tab-panels'}>
      {drawn.map((key) => {
        const item = tabs.items.find((i) => i.key === key)!;
        const isVisible = shown.includes(key);
        const rect = lastRect(key, rects[panes.find((pane) => pane.tabIds.includes(key))!.id]);
        return (
          <div
            key={key}
            role={hasRow ? 'tabpanel' : undefined}
            id={panelDomId(scope, key)}
            aria-labelledby={hasRow ? tabDomId(scope, key) : undefined}
            className="next-tab-panel"
            tabIndex={-1}
            inert={!isVisible}
            onPointerDownCapture={() => touch(key)}
            // Focus that comes from nowhere is content taking it as it loads, not the person moving here.
            onFocusCapture={(event) => { if (event.relatedTarget) touch(key); }}
            style={{
              // The same properties measured or not, so none is left over from the other.
              ...(rect ?? { top: 0, left: 0, width: '100%', height: '100%' }),
              // `visible` inside a tab would show it through that tab while it is hidden.
              visibility: isVisible ? (nested ? 'inherit' : 'visible') : 'hidden',
              pointerEvents: isVisible && !isDragging ? 'auto' : 'none',
              // Its state, its edit and how far it was scrolled stay; only its layout and styles are left uncomputed.
              contentVisibility: narrow && !isVisible && !recent.includes(key) ? 'hidden' : undefined,
            }}
          >
            <TabContent item={item} isVisible={isVisible && !covered && (nested?.isVisible ?? true)} tabs={tabs} />
          </div>
        );
      })}
    </div>
  );
}
