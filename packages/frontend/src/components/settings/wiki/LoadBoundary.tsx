import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LoadingState, Notice } from '../../ui';
import type { Loaded } from './useLoad';

/**
 * The loading and failure states of one request; the children get what was loaded. What was shown stays when reading it
 * again fails: taking it down would take what was written in it.
 */
export function LoadBoundary<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  const { t } = useTranslation(['wiki', 'common']);
  const failed = loaded.error !== null && (
    <Notice tone="danger" role="alert" action={<Button size="sm" onClick={loaded.reload}>{t('common:actions.retry')}</Button>}>
      {t(loaded.data === null ? 'loadFailed' : 'reloadFailed', { error: loaded.error })}
    </Notice>
  );
  if (loaded.data === null) return failed || <div role="status"><LoadingState /></div>;
  // The same places in both states, so that the children are not made anew.
  return <>{failed}{children(loaded.data)}</>;
}
