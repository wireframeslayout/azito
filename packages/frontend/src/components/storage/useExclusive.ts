import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../hooks/useToast';

/** Runs `work` alone. Answers `null`, after telling the user, when something else is still running. */
export type RunExclusive = <T>(work: () => Promise<T>) => Promise<T | null>;

/**
 * The one lock every change to the storage takes: uploads, moves, deletions, names and new entries. It is taken at
 * once and not with the next render, so two starts in the same moment cannot both get through.
 */
export function useExclusive() {
  const { t } = useTranslation('storage');
  const { showToast } = useToast();
  const held = useRef(false);
  const [busy, setBusy] = useState(false);

  /** `true` when nothing is running; otherwise says so to the user. */
  function checkFree(): boolean {
    if (held.current) showToast(t('list.busy'));
    return !held.current;
  }

  const runExclusive: RunExclusive = async (work) => {
    if (!checkFree()) return null;
    held.current = true;
    setBusy(true);
    try { return await work(); }
    finally { held.current = false; setBusy(false); }
  };

  return { busy, checkFree, runExclusive };
}
