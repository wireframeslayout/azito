// The proposals still waiting on a page that changed: put onto the new page where the two changes are apart, to be looked
// at again; otherwise they have to be submitted again (`stale`).
import { parsePage, serializePage, versionOf } from './pageFormat';
import { mergePage } from './pageMerge';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import type { ProposalRecord } from './wikiRecords';
import type { PageContent } from './wikiTypes';

function rebase(store: SqliteWikiRepository, proposal: ProposalRecord, current: PageContent | null): void {
  const base = proposal.baseContent === null ? null : parsePage(proposal.baseContent);
  if ((base && versionOf(base)) === (current && versionOf(current))) return;
  const merged = base && current ? mergePage(base, current, parsePage(proposal.content)) : null;
  if (!current || !merged || versionOf(merged) === versionOf(current)) {
    store.setProposalStatus(proposal.id, 'stale');
    return;
  }
  store.rebaseProposal(proposal.id, serializePage(current), serializePage(merged));
}

export function rebasePending(store: SqliteWikiRepository, folder: string, pageId: string, current: PageContent | null): void {
  for (const proposal of store.pendingOfPage(folder, pageId)) rebase(store, proposal, current);
}
