import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FrameErrorBoundary } from '../../FrameErrorBoundary';
import { panelDomId, tabDomId } from './domIds';
import { kindFor } from './tabKinds';
import type { NextTabs, TabItem } from './useNextTabs';
import UnknownTab from './UnknownTab';

/**
 * The keys of the tabs drawn so far, oldest first. A tab is drawn when first selected and kept until closed, so that
 * an edit survives a visit elsewhere; the order never changes, so reordering the row does not move an editor in the page.
 */
function useDrawnTabs(items: TabItem[], activeId: string | null): string[] {
  const [drawn, setDrawn] = useState<string[]>([]);
  const kept = drawn.filter((key) => items.some((item) => item.key === key));
  if (activeId !== null && !kept.includes(activeId) && items.some((item) => item.key === activeId)) kept.push(activeId);
  if (kept.length !== drawn.length || kept.some((key, i) => key !== drawn[i])) setDrawn(kept);
  return kept;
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
        onClose={() => tabs.close(key)}
      />
    </div>
  );
}

function TabContent({ item, isVisible, tabs }: { item: TabItem; isVisible: boolean; tabs: NextTabs }) {
  const { t } = useTranslation('workspace');
  const { tab, key } = item;
  const close = () => tabs.close(key);
  if (tab.status === 'unknown') return <UnknownTab message={t('frame.next.tabs.cannotOpen')} onClose={close} />;
  const { Body } = kindFor(tab);
  return (
    <FrameErrorBoundary fallback={<TabFailure item={item} tabs={tabs} />}>
      <Body
        data={tab.data}
        isVisible={isVisible}
        open={tabs.open}
        close={close}
        setData={(data) => tabs.setData(key, data)}
        setTitle={(title) => tabs.setTitle(key, title)}
        setDirty={(dirty) => tabs.setDirty(key, dirty)}
      />
    </FrameErrorBoundary>
  );
}

export default function TabHost({ tabs }: { tabs: NextTabs }) {
  const drawn = useDrawnTabs(tabs.items, tabs.activeId);
  return (
    <div className="next-tab-panels">
      {drawn.map((key) => {
        const item = tabs.items.find((i) => i.key === key)!;
        const isVisible = key === tabs.activeId;
        return (
          <div
            key={key}
            role="tabpanel"
            id={panelDomId(key)}
            aria-labelledby={tabDomId(key)}
            className="next-tab-panel"
            inert={!isVisible}
            style={{ visibility: isVisible ? 'visible' : 'hidden', pointerEvents: isVisible ? 'auto' : 'none' }}
          >
            <TabContent item={item} isVisible={isVisible} tabs={tabs} />
          </div>
        );
      })}
    </div>
  );
}
