import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { countUnsentWork, type UnsentWork } from '../../lib/conversationStorage';
import { Notice } from '../ui/Notice';

/** What is unsent now, also after another tab has written. */
export function useUnsentWork(): { work: UnsentWork; hasGrown: () => boolean } {
  const [work, setWork] = useState(countUnsentWork);
  const shown = useRef(work);
  shown.current = work;

  useEffect(() => {
    const recount = () => setWork(countUnsentWork());
    window.addEventListener('storage', recount);
    return () => window.removeEventListener('storage', recount);
  }, []);

  /** Counts again; true when there is more to lose than was on the screen, which has then to be read first. */
  const hasGrown = useCallback(() => {
    const now = countUnsentWork();
    const grown = now.drafts > shown.current.drafts || now.queued > shown.current.queued;
    setWork(now);
    return grown;
  }, []);

  return { work, hasGrown };
}

/** On a screen that changes the key: what would be lost if the new one is read-only. Which it is, is not known before. */
export default function UnsentWorkNotice({ work }: { work: UnsentWork }) {
  const { t } = useTranslation('common');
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
