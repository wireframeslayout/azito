import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../../ui';
import { batchBlockers } from './proposalChecks';
import { PROVENANCE_FIELDS } from './provenance';
import { WikiDiff } from './WikiDiff';
import type { ProposalDetail } from './wikiTypes';

export interface Confirmations {
  acknowledgeSecrets?: boolean;
  confirmUnseen?: boolean;
}

interface ProposalDetailViewProps {
  detail: ProposalDetail;
  busy: boolean;
  selected: boolean;
  samePageSelected: boolean;
  onSelect: (selected: boolean) => void;
  onApply: (confirmations: Confirmations) => void;
  onReject: () => void;
}

function Check({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="wiki-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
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
          <div key={field}><dt>{t(`proposal.provenanceField.${field}`)}</dt><dd>{from[field]}</dd></div>
        ))}
      </dl>
    </section>
  );
}

/** What has to be judged, then the difference, then the decision. */
export function ProposalDetailView({ detail, busy, selected, samePageSelected, onSelect, onApply, onReject }: ProposalDetailViewProps) {
  const { t } = useTranslation('wiki');
  const [secrets, setSecrets] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const blockers = batchBlockers(detail, samePageSelected && !selected);
  const needsSecrets = detail.secretFindings.length > 0;
  const needsUnseen = detail.requiresUnseenConfirmation;
  const ready = (!needsSecrets || secrets) && (!needsUnseen || unseen);
  return (
    <div className="wiki-stack">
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
      {needsSecrets && <Check checked={secrets} onChange={setSecrets} label={t('proposal.confirmSecrets')} />}
      {needsUnseen && <Check checked={unseen} onChange={setUnseen} label={t('proposal.confirmUnseen')} />}
      {blockers.length > 0 && <p className="wiki-dim">{t('proposal.single', { reasons: blockers.map((b) => t(`proposal.blocker.${b}`)).join('・') })}</p>}
      <div className="wiki-row wiki-end">
        <label className="wiki-check wiki-grow">
          <input type="checkbox" checked={selected} disabled={blockers.length > 0 || busy} onChange={(e) => onSelect(e.target.checked)} />
          {t('proposal.select')}
        </label>
        <Button size="sm" disabled={busy} onClick={onReject}>{t('proposal.reject')}</Button>
        <Button size="sm" variant="primary" disabled={busy || !ready}
          onClick={() => onApply({ ...(needsSecrets ? { acknowledgeSecrets: true } : {}), ...(needsUnseen ? { confirmUnseen: true } : {}) })}>
          {t('proposal.apply')}
        </Button>
      </div>
    </div>
  );
}
