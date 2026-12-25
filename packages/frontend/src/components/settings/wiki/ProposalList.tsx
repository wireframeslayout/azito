import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useToastClearance } from '../../../hooks/useToast';
import { Button, Chip, EmptyState, SectionHeader } from '../../ui';
import { ProposalCard } from './ProposalCard';
import { useProvenanceText } from './provenance';
import { useProposalQueue } from './useProposalQueue';
import { inScope, type Project, type Proposal, type ScopeFilter } from './wikiTypes';

interface ProposalListProps {
  scope: ScopeFilter;
  projects: Project[];
  waiting: Proposal[];
  /** Can no longer be applied: the page changed, or applying failed. */
  stuck: Proposal[];
  initialOpen: number | null;
  onChanged: () => void;
}

/** ↑ ↓ move between the cards. */
function moveBetweenCards(event: KeyboardEvent<HTMLUListElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const heads = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-card-head]')];
  const at = heads.indexOf(event.target as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  heads[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

function Stuck({ proposals, busy, onDismiss }: { proposals: Proposal[]; busy: boolean; onDismiss: (p: Proposal) => void }) {
  const { t } = useTranslation('wiki');
  const provenanceText = useProvenanceText();
  return (
    <section aria-label={t('proposal.stuck')}>
      <SectionHeader>{t('proposal.stuck')}</SectionHeader>
      <ul className="wiki-stack wiki-list">
        {proposals.map((p) => (
          <li key={p.id} className="wiki-card wiki-history">
            <div className="wiki-grow">
              <span className="wiki-card-title">{p.title}</span>
              <div className="wiki-row">
                <Chip tone="orange">{t(p.status === 'failed' ? 'proposal.failed' : 'proposal.stale')}</Chip>
                <span className="wiki-dim">{provenanceText(p.provenance)}</span>
              </div>
            </div>
            <Button size="sm" disabled={busy} onClick={() => onDismiss(p)} aria-label={t('proposal.dismissOf', { title: p.title })}>{t('proposal.dismiss')}</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProposalList({ scope, projects, waiting, stuck, initialOpen, onChanged }: ProposalListProps) {
  const { t } = useTranslation('wiki');
  const [open, setOpen] = useState<number | null>(initialOpen);
  const shown = waiting.filter((p) => inScope(p.scope, scope));
  const lost = stuck.filter((p) => inScope(p.scope, scope));
  const queue = useProposalQueue(shown, onChanged);
  const bar = useRef<HTMLDivElement>(null);
  useToastClearance(bar, queue.selected.length > 0);

  return (
    <div className="wiki-stack">
      {shown.length === 0 && <EmptyState title={t('proposal.none')} description={t('proposal.noneHint')} />}
      {shown.length > 0 && (
        <ul ref={queue.list} className="wiki-stack wiki-list" onKeyDown={moveBetweenCards} aria-label={t('tabs.proposals')}>
          {shown.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              projects={projects}
              open={open === proposal.id}
              busy={queue.busy}
              selected={queue.isSelected(proposal)}
              samePageSelected={queue.samePageSelected(proposal)}
              onToggle={() => setOpen((now) => (now === proposal.id ? null : proposal.id))}
              onSelect={(on) => queue.select(proposal, on)}
              onApply={(confirmations) => void queue.apply(proposal, confirmations)}
              onReject={() => void queue.reject(proposal)}
            />
          ))}
        </ul>
      )}
      {queue.selected.length > 0 && (
        <div ref={bar} className="wiki-bar floating-surface" role="region" aria-label={t('proposal.selection')}>
          <span className="wiki-grow" aria-live="polite">{t('proposal.selectedCount', { count: queue.selected.length })}</span>
          <Button size="sm" disabled={queue.busy} onClick={queue.clear}>{t('proposal.clear')}</Button>
          <Button size="sm" variant="primary" loading={queue.busy} onClick={() => void queue.applySelected()}>
            {t('proposal.applyMany', { count: queue.selected.length })}
          </Button>
        </div>
      )}
      {lost.length > 0 && <Stuck proposals={lost} busy={queue.busy} onDismiss={(p) => void queue.reject(p)} />}
    </div>
  );
}
