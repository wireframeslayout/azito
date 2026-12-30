import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui';
import { batchBlockers } from './proposalChecks';
import { ProposalReview, type Confirmations } from './ProposalReview';
import type { ProposalDetail } from './wikiTypes';

interface ProposalDetailViewProps {
  detail: ProposalDetail;
  busy: boolean;
  selected: boolean;
  samePageSelected: boolean;
  onSelect: (selected: boolean) => void;
  onApply: (confirmations: Confirmations) => void;
  onReject: () => void;
}

/** What has to be judged, then the difference, then the decision. */
export function ProposalDetailView({ detail, busy, selected, samePageSelected, onSelect, onApply, onReject }: ProposalDetailViewProps) {
  const { t } = useTranslation('wiki');
  const [confirmed, setConfirmed] = useState<Confirmations>({});
  const blockers = batchBlockers(detail, samePageSelected && !selected);
  const needsSecrets = detail.secretFindings.length > 0;
  const needsUnseen = detail.requiresUnseenConfirmation;
  const ready = (!needsSecrets || confirmed.acknowledgeSecrets === true) && (!needsUnseen || confirmed.confirmUnseen === true);
  return (
    <div className="wiki-stack">
      <ProposalReview detail={detail} confirmations={confirmed} onConfirm={setConfirmed} />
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
