import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { Notice, VisibleText } from '../../ui';

type Counts = NonNullable<AutomationPreviewView['issues']>;

/** What is open now, and whether it is taken too. */
export default function IssueCounts({ counts, includeExisting, onChange }: {
  counts: Counts | null;
  includeExisting: boolean;
  onChange: (includeExisting: boolean) => void;
}) {
  const { t } = useTranslation('automations');
  const name = useId();
  if (counts === null) return <Notice tone="warning">{t('review.issues.unreadable')}</Notice>;
  const { unattended } = counts;
  return (
    <fieldset className="automation-choices">
      <legend>{t('review.issues.title', { matching: counts.matching, unhandled: counts.unhandled })}</legend>
      {([false, true] as const).map((include) => (
        <label key={String(include)} className="automation-check">
          <input type="radio" name={name} checked={includeExisting === include} onChange={() => onChange(include)} />
          <span>{t(include ? 'review.issues.existingToo' : 'review.issues.newOnly')}</span>
        </label>
      ))}
      {counts.overLimit && <p className="automation-error">{t('review.issues.overLimit')}</p>}
      {unattended.count > 0 && (
        <div>
          <p className="automation-meta">{t('review.issues.unattended', { count: unattended.count })}</p>
          <ul className="automation-notes">
            {unattended.authors.map((author) => <li key={author.userId}><VisibleText text={t('review.issues.author', { login: author.login, count: author.count })} /></li>)}
          </ul>
        </div>
      )}
      {unattended.unchecked > 0 && <p className="automation-meta">{t('review.issues.unchecked', { count: unattended.unchecked })}</p>}
      {unattended.movesPartlyHidden && <p className="automation-meta">{t('form.authors.gitlabMoves')}</p>}
    </fieldset>
  );
}
