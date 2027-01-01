import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../ui';
import { PROVENANCE_FIELDS } from './provenance';
import { WikiDiff } from './WikiDiff';
import type { ProposalDetail } from './wikiTypes';

export interface Confirmations {
  acknowledgeSecrets?: boolean;
  confirmUnseen?: boolean;
}

function Check({ checked, disabled, onChange, label, press, answerMissing }: {
  checked: boolean; disabled: boolean; onChange: (value: boolean) => void; label: string; press?: string; answerMissing?: boolean;
}) {
  return (
    <label className="wiki-check" data-press={press}>
      <input type="checkbox" checked={checked} disabled={disabled} data-answer-missing={answerMissing ? '' : undefined} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** Where the change comes from, field by field, so that a finding can be matched with what it is about. */
function Source({ from }: { from: ProposalDetail['provenance'] }) {
  const { t } = useTranslation('wiki');
  return (
    <section aria-label={t('proposal.field.provenance')}>
      <dl className="wiki-provenance">
        {PROVENANCE_FIELDS.filter((field) => from[field]).map((field) => (
          <div key={field}><dt>{t(`proposal.provenanceField.${field}`)}</dt><dd><VisibleText text={String(from[field])} /></dd></div>
        ))}
      </dl>
    </section>
  );
}

interface ProposalReviewProps {
  detail: ProposalDetail;
  confirmations: Confirmations;
  onConfirm: (confirmations: Confirmations) => void;
  disabled?: boolean;
  /** `data-press` of a box: for a caller that checks a click against what was pressed. */
  press?: (what: string) => string;
  /** Marks the first required confirmation that remains unchecked. */
  answerMissing?: boolean;
}

/** What has to be judged about a proposal: where it comes from, the warnings, the difference, and what to confirm. */
export function ProposalReview({ detail, confirmations, onConfirm, disabled = false, press, answerMissing = false }: ProposalReviewProps) {
  const { t } = useTranslation('wiki');
  const needsSecrets = detail.secretFindings.length > 0;
  const needsUnseen = detail.requiresUnseenConfirmation;
  return (
    <>
      <Source from={detail.provenance} />
      {detail.conflict !== 'none' && <Notice tone="warning">{t(`proposal.conflict.${detail.conflict}`)}</Notice>}
      {needsSecrets && (
        <Notice tone="danger" sub={<ul className="wiki-findings">{detail.secretFindings.map((f, i) => (
          <li key={i}>{f.field === 'provenance'
            ? `${t(`proposal.provenanceField.${PROVENANCE_FIELDS[f.line - 1]}`)}: ${t(`proposal.secretType.${f.type}`)}`
            : t('proposal.finding', { field: t(`proposal.field.${f.field}`), line: f.line, type: t(`proposal.secretType.${f.type}`) })}</li>
        ))}</ul>}>
          {t('proposal.secret')}
        </Notice>
      )}
      {needsUnseen && (
        <>
          <Notice tone="warning">{t('proposal.unseen')}</Notice>
          <WikiDiff lines={detail.unseenChanges} label={t('mark.unseen')} pageFile />
        </>
      )}
      <WikiDiff lines={detail.diff} label={t('proposal.diff')} pageFile />
      {needsSecrets && (
        <Check checked={confirmations.acknowledgeSecrets === true} disabled={disabled} label={t('proposal.confirmSecrets')} press={press?.('secrets')}
          answerMissing={answerMissing && confirmations.acknowledgeSecrets !== true}
          onChange={(value) => onConfirm({ ...confirmations, acknowledgeSecrets: value })}
        />
      )}
      {needsUnseen && (
        <Check checked={confirmations.confirmUnseen === true} disabled={disabled} label={t('proposal.confirmUnseen')} press={press?.('unseen')}
          answerMissing={answerMissing && (!needsSecrets || confirmations.acknowledgeSecrets === true) && confirmations.confirmUnseen !== true}
          onChange={(value) => onConfirm({ ...confirmations, confirmUnseen: value })}
        />
      )}
    </>
  );
}
