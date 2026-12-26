import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getUiToken, isClientToken } from '../api/token';
import { useAuthSelf, useIsReadOnly } from '../hooks/useAuthSelf';
import { CompactState, EmptyState, LoadingState } from './ui';

/**
 * Around a view whose data a `read` device may not fetch (shared/auth/clientReadRoutes.ts on the hub): the device is told so
 * instead of being shown an empty view. The view is not mounted, so it asks for nothing. `compact`: for a side panel.
 */
export default function ReadScopeGate({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const { t } = useTranslation('common');
  const { loading } = useAuthSelf();
  const readOnly = useIsReadOnly();
  // Only a device's token can turn out to be `read`: with the UI token the view does not wait, nor flash "loading".
  if (loading && isClientToken(getUiToken())) return <LoadingState />;
  if (!readOnly) return <>{children}</>;
  const title = t('readOnly.hidden');
  const description = t('readOnly.hiddenReason');
  return compact
    ? <CompactState icon="lock" title={title} description={description} />
    : <EmptyState title={title} description={description} />;
}
