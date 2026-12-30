import { Mark } from './Mark';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '../../../utils/time';
import { Chip } from '../../ui';
import { Icon } from '../../ui/Icon';
import { LoadBoundary } from './LoadBoundary';
import { ProposalDetailView } from './ProposalDetailView';
import type { Confirmations } from './ProposalReview';
import { useProvenanceText } from './provenance';
import { ScopeChip } from './ScopeChip';
import { useLoad } from './useLoad';
import { wikiCall } from './wikiApi';
import type { Project, Proposal } from './wikiTypes';

export interface ProposalCardProps {
  proposal: Proposal;
  projects: Project[];
  open: boolean;
  busy: boolean;
  selected: boolean;
  samePageSelected: boolean;
  onToggle: () => void;
  onSelect: (selected: boolean) => void;
  onApply: (confirmations: Confirmations) => void;
  onReject: () => void;
}

function Detail(props: ProposalCardProps) {
  const { proposal } = props;
  const loaded = useLoad(
    () => wikiCall('GET /api/wiki/proposals/:id', { params: { id: String(proposal.id) } }),
    `${proposal.id}|${proposal.revision}`,
  );
  return <LoadBoundary loaded={loaded}>{(detail) => <ProposalDetailView detail={detail} {...props} />}</LoadBoundary>;
}

export function ProposalCard(props: ProposalCardProps) {
  const { proposal, projects, open, selected, onToggle } = props;
  const { t } = useTranslation('wiki');
  const bodyId = useId();
  const provenanceText = useProvenanceText();
  return (
    <li className="wiki-card">
      <button type="button" className="wiki-card-head" data-card-head aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="wiki-grow">
          <span className="wiki-card-title">{proposal.title}</span>
          <span className="wiki-row">
            {selected && <Mark tone="green">{t('proposal.selected')}</Mark>}
            {proposal.isNewPage && <Mark tone="accent">{t('proposal.newPage')}</Mark>}
            {proposal.revision > 1 && <Mark tone="purple">{t('proposal.rebased')}</Mark>}
            {proposal.secretFindings.length > 0 && <Mark tone="red">{t('proposal.blocker.secret')}</Mark>}
            {proposal.conflict !== 'none' && <Mark tone="orange">{t('proposal.blocker.conflict')}</Mark>}
            {proposal.external && <Chip>{t('proposal.external')}</Chip>}
            <ScopeChip scope={proposal.scope} projects={projects} />
            <time className="wiki-dim" dateTime={proposal.createdAt}>{formatRelativeTime(proposal.createdAt)}</time>
          </span>
          <span className="wiki-dim wiki-clip">{provenanceText(proposal.provenance)}</span>
          {proposal.manualReasons.length > 0 && (
            <span className="wiki-dim wiki-clip">{proposal.manualReasons.map((r) => t(`reason.${r}`)).join('・')}</span>
          )}
        </span>
        <span aria-hidden="true" className={`wiki-chevron${open ? ' is-open' : ''}`}><Icon name="chevron-down" size={16} /></span>
      </button>
      {open && <div id={bodyId} className="wiki-card-body"><Detail {...props} /></div>}
    </li>
  );
}
