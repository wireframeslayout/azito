/** What a narrow screen lays over the tabs, kept in the history entry: the browser's "back" closes it. */
export interface MobileLayers {
  /** The list of threads is shown over the whole screen. */
  list: boolean;
  /** The list stands there by itself, because nothing was open. */
  unprompted: boolean;
  /** The sheet that is open: `menu`, or the list of one set of tabs. */
  sheet: string | null;
  /** The item shown over a list: numbers and kinds only, never a title or what was written (the history outlives the sign-in). */
  detail: DetailLayer | null;
}

export interface DetailLayer {
  /** The list it is of, as its tab is told apart: `actions`, or `actions:<thread>`. */
  list: string;
  /** `<source>:<number>`. */
  item: string;
  /** What it was: the same number may mean another kind of thing by the time it is read again. */
  kind: string;
}

export const MENU_SHEET = 'menu';
export const tabsSheet = (scope: string): string => `tabs:${scope}`;
export const isTabsSheet = (sheet: string | null): boolean => sheet?.startsWith('tabs:') === true;

interface LayerState {
  mobileList?: boolean;
  mobileListUnprompted?: boolean;
  mobileSheet?: string;
  mobileDetail?: DetailLayer;
}

export function readLayers(state: unknown): MobileLayers {
  const kept = state as LayerState | null;
  return { list: kept?.mobileList === true, unprompted: kept?.mobileListUnprompted === true, sheet: kept?.mobileSheet ?? null, detail: kept?.mobileDetail ?? null };
}

/** The state of an entry with these layers, keeping what else it holds. */
export function layerState(state: unknown, { list, unprompted, sheet, detail }: MobileLayers): object {
  return {
    ...(state as object | null),
    mobileList: list || undefined,
    mobileListUnprompted: unprompted || undefined,
    mobileSheet: sheet ?? undefined,
    mobileDetail: detail ?? undefined,
  };
}
