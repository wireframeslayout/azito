import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { retryServersFetch } from '../../../../lib/serversFetch';
import { ServersUnavailableNotice } from '../../../files/ServersUnavailableNotice';

/** What is said while the list of servers, which a place needs, cannot be read; else null. */
export function useServersNotice() {
  const { t } = useTranslation('workspace');
  const { t: tc } = useTranslation('common');
  const { serversLoaded, serversError, refresh } = useServerStatuses();
  const [retrying, setRetrying] = useState(false);
  if (serversLoaded || !serversError) return null;
  return (
    <ServersUnavailableNotice
      message={t('threadFiles.serversUnavailable', { reason: serversError })}
      retryLabel={tc('actions.retry')}
      retryingLabel={tc('actions.retrying')}
      onRetry={() => { void retryServersFetch(refresh, setRetrying); }}
      retrying={retrying}
    />
  );
}
