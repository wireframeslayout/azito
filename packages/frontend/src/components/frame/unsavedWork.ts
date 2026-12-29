import { useEffect } from 'react';
import { FORM_TAB_TYPES, type PersistedTab } from '../../hooks/useTabPersistence';

/** What the frame on screen would lose by being taken down, by name. Kept outside React: it is only read when asked for. */
let names: readonly string[] = [];

export function getUnsavedWork(): readonly string[] {
  return names;
}

export function useReportUnsavedNames(unsaved: readonly string[]): void {
  useEffect(() => {
    names = unsaved;
    return () => { names = []; };
  }, [unsaved]);
}

/** Form tabs carry no dirty mark, so an open one counts. */
export function useReportUnsavedWork(tabs: readonly PersistedTab[]): void {
  useReportUnsavedNames(tabs.filter((tab) => tab.dirty || FORM_TAB_TYPES.includes(tab.type)).map((tab) => tab.label));
}
