import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { isHubRolledBack, subscribeHubVersion } from '../../api/hubVersion';
import { returnAllUnsent } from '../../lib/chatOutbox';
import { giveBack, setSendError } from '../transcript/composerDraftStore';

/**
 * When the hub turns out to be rolled back, the messages still waiting to be sent go back to their inputs: the page loaded
 * next (the older one) would otherwise send them by itself.
 */
export function useReturnUnsentMessages(): void {
  const { t } = useTranslation('common');
  const rolledBack = useSyncExternalStore(subscribeHubVersion, isHubRolledBack);
  useEffect(() => {
    if (!rolledBack) return;
    returnAllUnsent(t('hubVersion.refused'), (sessionId, restore) => {
      giveBack(`session-${sessionId}`, restore);
      setSendError(`session-${sessionId}`, t('hubVersion.refused'));
    });
  }, [rolledBack, t]);
}
