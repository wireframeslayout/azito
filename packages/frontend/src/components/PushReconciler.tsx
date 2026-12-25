import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ensurePushSubscription } from '../utils/pushNotifications';
import { useIsReadOnly } from '../hooks/useAuthSelf';

export function PushReconciler() {
  const { i18n } = useTranslation();
  const ran = useRef(false);
  // A read device cannot subscribe, and reconciling at every load would only be refused.
  const readOnly = useIsReadOnly();

  useEffect(() => {
    if (ran.current || readOnly) return;
    ran.current = true;
    const lang = i18n.resolvedLanguage === 'ja' ? 'ja' : 'en';
    ensurePushSubscription(lang).catch((err) => console.warn('[PushReconciler]', err));
  }, [i18n, readOnly]);

  return null;
}
