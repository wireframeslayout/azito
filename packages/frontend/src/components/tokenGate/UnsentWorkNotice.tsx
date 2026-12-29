import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { countUnsentWork } from '../../lib/conversationStorage';
import { Notice } from '../ui/Notice';

/** On a screen that changes the key: what would be lost if the new one is read-only. Which it is, is not known before. */
export default function UnsentWorkNotice() {
  const { t } = useTranslation('common');
  const [work] = useState(countUnsentWork);
  if (work.drafts === 0 && work.queued === 0) return null;
  return (
    <Notice tone="warning" style={{ marginTop: 'var(--space-3)' }}>
      {t('tokenGate.unsent.lead')}
      <ul className="token-gate-unsent">
        {work.drafts > 0 && <li>{t('tokenGate.unsent.drafts', { total: work.drafts })}</li>}
        {work.queued > 0 && <li>{t('tokenGate.unsent.queued', { total: work.queued })}</li>}
      </ul>
    </Notice>
  );
}
