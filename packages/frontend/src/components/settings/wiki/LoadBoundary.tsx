import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LoadingState, Notice } from '../../ui';
import type { Loaded } from './useLoad';

/** The loading and failure states of one request; the children get what was loaded. */
export function LoadBoundary<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  const { t } = useTranslation(['wiki', 'common']);
  if (loaded.error !== null) {
    return (
      <Notice tone="danger" role="alert" action={<Button size="sm" onClick={loaded.reload}>{t('common:actions.retry')}</Button>}>
        {t('loadFailed', { error: loaded.error })}
      </Notice>
    );
  }
  if (loaded.data === null) return <div role="status"><LoadingState /></div>;
  return <>{children(loaded.data)}</>;
}
