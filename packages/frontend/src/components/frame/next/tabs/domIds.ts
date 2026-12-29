/** A tab's key may hold spaces (a path), which `aria-controls` would read as two ids. */
export const tabDomId = (key: string): string => `next-tab-${encodeURIComponent(key)}`;
export const panelDomId = (key: string): string => `next-tabpanel-${encodeURIComponent(key)}`;
