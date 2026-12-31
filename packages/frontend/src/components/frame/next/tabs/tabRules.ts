import type { LayoutNode } from '../../../../hooks/paneLayoutTree';
import type { KindLevel, KnownTab } from './tabTypes';

/** What a set of tabs takes and how it may be split. */
export interface TabRules {
  /** Takes the kinds of this level and those of any. */
  level: Exclude<KindLevel, 'any'>;
  dirs: readonly Extract<LayoutNode, { type: 'split' }>['dir'][];
  maxPanes: number;
  /** Always there, exactly once. */
  fixed?: Pick<KnownTab, 'key' | 'no' | 'kind' | 'data' | 'title'>;
}

/** The screen's own tabs. */
export const UPPER_RULES: TabRules = { level: 'screen', dirs: ['row'], maxPanes: 2 };
