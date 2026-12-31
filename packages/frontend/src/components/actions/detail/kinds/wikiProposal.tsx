import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { ProposalReview, type Confirmations } from '../../../settings/wiki/ProposalReview';
import { ChoiceButtons, VisibleText } from '../../../ui';
import { contentKey, defineKind, type DetailProps } from '../kindTypes';

type Proposal = RouteResponse<'GET /api/wiki/proposals/:id'>;
type WikiDraft = { [K in keyof Confirmations]: Confirmations[K] } & { action?: 'apply' | 'reject' };

/** What is not there is left out: the list's choices carry no unticked box. */
function draftOf({ action, acknowledgeSecrets, confirmUnseen }: WikiDraft): WikiDraft | null {
  const next: WikiDraft = {
    ...(action && { action }), ...(acknowledgeSecrets && { acknowledgeSecrets }), ...(confirmUnseen && { confirmUnseen }),
  };
  return Object.keys(next).length > 0 ? next : null;
}

function Content({ detail, draft, setDraft, press, disabled, missing }: DetailProps<Proposal, WikiDraft>) {
  return (
    <div className="wiki-stack">
      <p className="action-meta-line"><VisibleText text={detail.pageId} oneLine /></p>
      <ProposalReview detail={detail} confirmations={draft ?? {}} disabled={disabled} press={press}
        answerMissing={missing === 'confirmChecks'}
        onConfirm={(confirmations) => setDraft(draftOf({ ...confirmations, action: draft?.action }), [])}
      />
    </div>
  );
}

function Answer({ draft, setDraft, holds, press, disabled, missing }: DetailProps<Proposal, WikiDraft>) {
  const { t } = useTranslation('wiki');
  const { t: tw } = useTranslation('workspace');
  return (
    <ChoiceButtons
      ariaLabel={tw('actions.choices')}
      recommendedLabel={tw('actions.recommended')}
      options={[{ id: 'apply', label: t('proposal.apply') }, { id: 'reject', label: t('proposal.reject') }]}
      value={holds('decision') ? draft?.action ?? null : null}
      onChange={(action) => setDraft(draftOf({ ...draft, action: (action as WikiDraft['action']) ?? undefined }), ['decision'])}
      pressValue={press}
      disabled={disabled}
      answerMissing={missing === 'choose' || missing === 'reselect'}
    />
  );
}

const contentOf = ({ title, diff, unseenChanges, secretFindings, conflict, provenance, requiresUnseenConfirmation }: Proposal) => ({
  title,
  diff: JSON.stringify(diff),
  unseen: JSON.stringify([requiresUnseenConfirmation, unseenChanges]),
  secrets: JSON.stringify(secretFindings),
  conflict,
  provenance: JSON.stringify(provenance),
});

export const wikiProposalKind = defineKind<Proposal, WikiDraft>({
  Content,
  Answer,
  missing: (detail, draft) => {
    if (!draft?.action) return 'choose';
    if (draft.action === 'reject') return null;
    const unconfirmed = (detail.secretFindings.length > 0 && !draft.acknowledgeSecrets)
      || (detail.requiresUnseenConfirmation && !draft.confirmUnseen);
    return unconfirmed ? 'confirmChecks' : null;
  },
  contentOf,
  parts: (detail, item) => ({ decision: contentKey(item.rev, contentOf(detail)) }),
  used: (draft) => (draft.action ? ['decision'] : []),
  finalize: (draft) => (draft.action === 'reject' ? { action: 'reject' } : draft),
});
