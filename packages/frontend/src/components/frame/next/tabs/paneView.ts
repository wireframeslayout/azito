import type { LayoutNode } from '../../../../hooks/paneLayoutTree';
import { SPLITTER_PX } from '../../../workspace/SplitLayout';
import { clampRatioForMinSizes, subtreeMinSizePx } from '../../../workspace/paneDropZone';
import type { TabsLayout } from './tabTypes';

const NARROWEST_PANE_PX = 300;
const SHORTEST_PANE_PX = 160;
/** `SplitLayout` takes half the splitter off each side of the ratio, so it is given that much more to keep. */
export const MIN_PANE_PX = NARROWEST_PANE_PX + SPLITTER_PX / 2;
export const MIN_PANE_HEIGHT_PX = SHORTEST_PANE_PX + SPLITTER_PX / 2;
/** Under this width there is no room for two panes. */
const NARROW_PX = 2 * NARROWEST_PANE_PX + SPLITTER_PX;
/** Not the id of either pane: the one row keeps its place on screen whichever pane was touched last. */
const NARROW_PANE_ID = 'narrow';

export interface Size {
  width: number;
  height: number;
}

export interface PaneView extends TabsLayout {
  isNarrow: boolean;
}

/** Whether every pane of the tree can have its least size in a content of `size` (null: not measured, taken to fit). */
export function fits(root: LayoutNode, size: Size | null): boolean {
  if (!size) return true;
  return subtreeMinSizePx(root, 'row', NARROWEST_PANE_PX, SPLITTER_PX) <= size.width
    && subtreeMinSizePx(root, 'col', SHORTEST_PANE_PX, SPLITTER_PX) <= size.height;
}

/** The tree with each split moved as far as needed for both of its sides to keep their least size. */
function clamped(node: LayoutNode, { width, height }: Size): LayoutNode {
  if (node.type === 'pane') return node;
  const isRow = node.dir === 'row';
  const length = isRow ? width : height;
  const least = (side: LayoutNode) => subtreeMinSizePx(side, node.dir, isRow ? MIN_PANE_PX : MIN_PANE_HEIGHT_PX, SPLITTER_PX);
  const ratio = clampRatioForMinSizes(length, SPLITTER_PX, least(node.a), least(node.b), node.ratio);
  const first = length * ratio - SPLITTER_PX / 2;
  const within = (part: number): Size => (isRow ? { width: part, height } : { width, height: part });
  return { ...node, ratio, a: clamped(node.a, within(first)), b: clamped(node.b, within(length - SPLITTER_PX - first)) };
}

/**
 * The panes as they are drawn in a content of `size` (null: not measured yet). The saved ones stay as they are: a narrow
 * content, or one they do not fit, shows their tabs in one row.
 */
export function paneView(layout: TabsLayout, keys: string[], activeId: string | null, size: Size | null): PaneView {
  const { root } = layout;
  const isNarrow = size !== null && (size.width < NARROW_PX || (root.type === 'split' && !fits(root, size)));
  if (root.type !== 'split') return { ...layout, isNarrow };
  if (isNarrow) {
    const row: LayoutNode = { type: 'pane', id: NARROW_PANE_ID, tabIds: keys, activeTabId: activeId };
    return { root: row, focusedPaneId: NARROW_PANE_ID, isNarrow };
  }
  return { ...layout, root: size === null ? root : clamped(root, size), isNarrow };
}
