import type { LayoutNode } from '../../../../hooks/paneLayoutTree';
import { SPLITTER_PX } from '../../../workspace/SplitLayout';
import { clampRatioForMinSizes } from '../../../workspace/paneDropZone';
import type { TabsLayout } from './tabTypes';

const NARROWEST_PANE_PX = 300;
/** `SplitLayout` takes half the splitter off each side of the ratio, so it is given that much more to keep. */
export const MIN_PANE_PX = NARROWEST_PANE_PX + SPLITTER_PX / 2;
/** Under this width there is no room for two panes. */
export const NARROW_PX = 2 * NARROWEST_PANE_PX + SPLITTER_PX;
/** Not the id of either pane: the one row keeps its place on screen whichever pane was touched last. */
const NARROW_PANE_ID = 'narrow';

export interface PaneView extends TabsLayout {
  isNarrow: boolean;
}

/**
 * The panes as they are drawn in a content of `width` (null: not measured yet). The saved ones stay as they are: a
 * narrow content shows their tabs in one row, and a wide one keeps both sides at their least width.
 */
export function paneView(layout: TabsLayout, keys: string[], activeId: string | null, width: number | null): PaneView {
  const isNarrow = width !== null && width < NARROW_PX;
  const { root } = layout;
  if (root.type !== 'split') return { ...layout, isNarrow };
  if (isNarrow) {
    const row: LayoutNode = { type: 'pane', id: NARROW_PANE_ID, tabIds: keys, activeTabId: activeId };
    return { root: row, focusedPaneId: NARROW_PANE_ID, isNarrow };
  }
  const ratio = width === null ? root.ratio : clampRatioForMinSizes(width, SPLITTER_PX, MIN_PANE_PX, MIN_PANE_PX, root.ratio);
  return { ...layout, root: { ...root, ratio }, isNarrow };
}
