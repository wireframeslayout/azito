/**
 * `scope` keeps the ids of one set of tabs apart from another's, which may hold the same thing. A tab's key may hold
 * spaces (a path), which `aria-controls` would read as two ids.
 */
export const tabDomId = (scope: string, key: string): string => `next-${scope}tab-${encodeURIComponent(key)}`;
export const panelDomId = (scope: string, key: string): string => `next-${scope}tabpanel-${encodeURIComponent(key)}`;
