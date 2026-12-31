import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { FORM_TAB_TYPES, type PersistedTab } from '../../hooks/useTabPersistence';

/** What the frame on screen would lose by being taken down, by name. Kept outside React: it is only read when asked for. */
let names: readonly string[] = [];

export function getUnsavedWork(): readonly string[] {
  return names;
}

export function useReportUnsavedNames(unsaved: readonly string[]): void {
  useEffect(() => { names = unsaved; }, [unsaved]);
  // Emptied only when the frame goes: emptied between two draws, a question asked right then would name nothing.
  useEffect(() => () => { names = []; }, []);
}

/** Form tabs carry no dirty mark, so an open one counts. */
export function useReportUnsavedWork(tabs: readonly PersistedTab[]): void {
  useReportUnsavedNames(tabs.filter((tab) => tab.dirty || FORM_TAB_TYPES.includes(tab.type)).map((tab) => tab.label));
}

const NAMES_SHOWN = 3;

/** The names as a question about losing them says them. */
export function listNames(lost: readonly string[], t: TFunction): string {
  const shown = lost.slice(0, NAMES_SHOWN).join(', ');
  return lost.length > NAMES_SHOWN ? `${shown} ${t('workspace:frame.confirm.more', { count: lost.length - NAMES_SHOWN })}` : shown;
}
