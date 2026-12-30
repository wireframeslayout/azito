/** The browsers this window is connected to and counted in by the hub, by `browserTabKey`. */
const live = new Set<string>();

export function setViewLive(viewKey: string, isLive: boolean): void {
  if (isLive) live.add(viewKey);
  else live.delete(viewKey);
}

export const isViewLive = (viewKey: string): boolean => live.has(viewKey);
