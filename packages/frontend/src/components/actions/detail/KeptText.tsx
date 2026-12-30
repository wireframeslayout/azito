import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../lib/unusualCharacters';
import { FormTextarea } from '../../ui';
import type { Draft } from '../answerDrafts';

/** Words written for questions that are not asked any more: not sent, and there to be copied. */
export default function KeptText({ draft }: { draft: Draft | undefined }) {
  const { t } = useTranslation('workspace');
  if (!draft?.earlier) return null;
  return (
    <section className="action-section" aria-label={t('actions.detail.earlier')}>
      <h4>{t('actions.detail.earlier')}</h4>
      {draft.earlierDropped && <p className="action-meta-line">{t('actions.detail.earlierDropped')}</p>}
      {draft.earlier.map(({ question, text }) => {
        const name = question ? t('actions.detail.earlierFor', { question: revealUnusual(question, true) }) : t('actions.detail.earlier');
        return (
          <label key={text} className="action-section">
            <span className="action-meta-line">{name}</span>
            <FormTextarea rows={2} readOnly value={text} />
          </label>
        );
      })}
    </section>
  );
}
