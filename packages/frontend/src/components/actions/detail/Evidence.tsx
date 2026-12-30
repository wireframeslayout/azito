import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { hubTime } from '../../../lib/hubTime';
import { formatDateTime } from '../../storage/entryText';
import QuoteCard from './QuoteCard';

/** What an action was asked on, or is to be done with: the reasons and the quotes. */
export default function Evidence({ evidence }: { evidence: RouteResponse<'GET /api/actions/:id'>['evidence'] }) {
  const { t, i18n } = useTranslation('workspace');
  if (evidence.length === 0) return null;
  return (
    <section className="action-section">
      <h4>{t('actions.detail.evidence')}</h4>
      {evidence.map((entry, index) => (entry.type === 'reason'
        ? <QuoteCard key={index} label={t('actions.detail.reason')} content={entry.text} />
        : (
          <QuoteCard key={index} label={t('actions.detail.quote')} content={entry.text} source={entry.source} url={entry.url}
            when={entry.capturedAt ? t('actions.detail.capturedAt', { at: formatDateTime(hubTime(entry.capturedAt), i18n.language) }) : t('actions.detail.capturedUnknown')}
          />
        )))}
    </section>
  );
}
