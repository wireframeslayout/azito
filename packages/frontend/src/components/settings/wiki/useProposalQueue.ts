import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import type { Confirmations } from './ProposalReview';
import { messageOf, wikiCall } from './wikiApi';
import { pageKey, type Proposal } from './wikiTypes';

export interface BatchOutcome {
  applied: number;
  failures: Array<{ id: number; title: string; reason: string }>;
}

/** Selecting, applying and rejecting; after a decision the keyboard stays in the queue, on the card that moved up. */
export function useProposalQueue(proposals: Proposal[], onChanged: () => void, onDecided: (proposalId: number) => void) {
  const { t } = useTranslation('wiki');
  const { showToast } = useToast();
  /** Proposal id to the revision that was looked at. */
  const [picked, setPicked] = useState<Map<number, number>>(new Map());
  const [busy, setBusy] = useState(false);
  /** What the last "apply together" did, until it is closed. */
  const [outcome, setOutcome] = useState<BatchOutcome | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const focusAt = useRef<number | null>(null);

  // A proposal that moved onto a newer page has to be looked at again.
  const selected = proposals.filter((p) => picked.get(p.id) === p.revision);

  useEffect(() => {
    if (focusAt.current === null) return;
    const heads = list.current?.querySelectorAll<HTMLButtonElement>('[data-card-head]');
    heads?.[Math.min(focusAt.current, heads.length - 1)]?.focus();
    focusAt.current = null;
  }, [proposals]);

  const select = (proposal: Proposal, on: boolean) => setPicked((old) => {
    const next = new Map(old);
    if (on) next.set(proposal.id, proposal.revision);
    else next.delete(proposal.id);
    return next;
  });

  const run = async (action: () => Promise<string>, from: Proposal) => {
    setBusy(true);
    focusAt.current = proposals.indexOf(from);
    try {
      showToast(await action());
    } catch (err) {
      showToast(messageOf(err), { error: true });
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const call = (proposal: Proposal, confirmations: Confirmations) => wikiCall('POST /api/wiki/proposals/:id/apply', {
    params: { id: String(proposal.id) }, body: { revision: proposal.revision, ...confirmations },
  });

  return {
    list,
    busy,
    selected,
    select,
    clear: () => setPicked(new Map()),
    isSelected: (p: Proposal) => selected.includes(p),
    samePageSelected: (p: Proposal) => selected.some((other) => other.id !== p.id && pageKey(other) === pageKey(p)),
    apply: (p: Proposal, confirmations: Confirmations) => run(async () => {
      await call(p, confirmations);
      onDecided(p.id);
      return t('proposal.applied', { count: 1 });
    }, p),
    reject: (p: Proposal) => run(async () => {
      await wikiCall('POST /api/wiki/proposals/:id/reject', { params: { id: String(p.id) } });
      onDecided(p.id);
      return t('proposal.rejected');
    }, p),
    outcome,
    closeOutcome: () => setOutcome(null),
    applySelected: () => run(async () => {
      const failures: BatchOutcome['failures'] = [];
      for (const proposal of selected) {
        try {
          await call(proposal, {});
          onDecided(proposal.id);
          // What failed stays selected, to be looked at again.
          select(proposal, false);
        } catch (err) {
          failures.push({ id: proposal.id, title: proposal.title, reason: messageOf(err) });
        }
      }
      const applied = selected.length - failures.length;
      setOutcome({ applied, failures });
      return t('proposal.outcome', { applied, failed: failures.length });
    }, selected[0]),
  };
}
