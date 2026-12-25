import type { ProposalDetail } from './wikiTypes';

/** Why a proposal is applied on its own, with its reason in front of the person, and not with others. */
export type BatchBlocker = 'secret' | 'unseen' | 'conflict' | 'samePage';

export function batchBlockers(detail: ProposalDetail, samePageSelected: boolean): BatchBlocker[] {
  const blockers: BatchBlocker[] = [];
  if (detail.secretFindings.length > 0) blockers.push('secret');
  if (detail.requiresUnseenConfirmation) blockers.push('unseen');
  if (detail.conflict !== 'none') blockers.push('conflict');
  if (samePageSelected) blockers.push('samePage');
  return blockers;
}
