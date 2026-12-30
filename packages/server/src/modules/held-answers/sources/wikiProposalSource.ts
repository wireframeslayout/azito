import type { z } from 'zod';
import type { wikiProposalAnswerSchema } from '@azito/contract';
import { readEach, unreadableWarner } from '../../../shared/readEach';
import type { SessionPlace, SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import type { WikiModule } from '../../wiki/createWikiModule';
import { WikiError, type WikiAccess } from '../../wiki/wikiTypes';
import type { ProposalView, ProposalDetail } from '../../wiki/wikiViews';
import { itemNumber, SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export type WikiProposalAnswer = z.infer<typeof wikiProposalAnswerSchema>;

export interface WikiProposalSourceDeps {
  wiki: {
    queries: Pick<WikiModule['queries'], 'pendingProposals' | 'proposalById'>;
    changes: Pick<WikiModule['changes'], 'apply' | 'reject'>;
  };
  sessions: Pick<SqliteSessionRepository, 'placesOf'>;
  warn: (message: string) => void;
}

type Listed = ProposalView & Pick<ProposalDetail, 'requiresUnseenConfirmation'>;

/** The answers of the ledger's user: what a held answer decides is decided as the operator. */
const OPERATOR: WikiAccess = { role: 'operator' };

const CODES: Record<string, string> = {
  proposal_not_found: 'not_found', not_pending: 'already_answered', proposal_changed: 'changed', page_changed: 'changed',
};

function refusalOf(err: unknown): SourceRefusal {
  if (!(err instanceof WikiError)) throw err;
  return new SourceRefusal(CODES[err.code] ?? err.code, err.message);
}

/** The confirmations an apply needs now; the answer of a list carries them, so that the check takes it. */
function choicesOf({ secretFindings, requiresUnseenConfirmation }: Listed): AnswerChoice[] {
  const apply = {
    action: 'apply',
    ...(secretFindings.length > 0 && { acknowledgeSecrets: true }),
    ...(requiresUnseenConfirmation && { confirmUnseen: true }),
  };
  return [
    { id: 'apply', label: '反映', labelKey: 'apply', recommended: false, answer: apply },
    { id: 'reject', label: '見送り', labelKey: 'reject', recommended: false, answer: { action: 'reject' } },
  ];
}

/** The proposals to the wiki that wait for a person. */
export function wikiProposalSource({ wiki, sessions, warn }: WikiProposalSourceDeps): AnswerSource<WikiProposalAnswer> {
  const unreadable = unreadableWarner('[waiting-items] wiki proposal', warn);
  const find = (itemId: string): ProposalDetail | null => {
    const id = itemNumber(itemId);
    return id === null ? null : wiki.queries.proposalById(id);
  };
  const require = (itemId: string): ProposalDetail => {
    const proposal = find(itemId);
    if (!proposal) throw new SourceRefusal('not_found', 'No such proposal');
    return proposal;
  };
  // A proposal outlives its conversation: one that is gone, or that was not named by a number, leaves it without one.
  const conversationId = ({ provenance }: ProposalView): number | null => (
    provenance.sessionId === undefined ? null : itemNumber(provenance.sessionId)
  );
  const conversationsOf = (proposals: Listed[]): Map<number, SessionPlace> => (
    sessions.placesOf(proposals.map(conversationId).filter((id): id is number => id !== null))
  );
  const itemOf = (proposal: Listed, conversations: Map<number, SessionPlace>): SourceItem => {
    const id = conversationId(proposal);
    const session = id === null ? undefined : conversations.get(id);
    return {
      source: 'wiki_proposal',
      itemId: String(proposal.id),
      threadId: session?.taskId ?? null,
      projectId: proposal.scope.type === 'project' ? proposal.scope.projectId : null,
      title: proposal.title,
      open: proposal.status === 'pending',
      rev: String(proposal.revision),
      irreversible: false,
      createdAt: proposal.createdAt,
      kind: 'confirm',
      openFirst: proposal.secretFindings.length > 0 || proposal.conflict !== 'none' || proposal.requiresUnseenConfirmation,
      choices: choicesOf(proposal),
      commentable: null,
      sessionId: session?.id ?? null,
    };
  };

  return {
    list: () => {
      const proposals = wiki.queries.pendingProposals(unreadable);
      const conversations = conversationsOf(proposals);
      return readEach(proposals, (proposal) => itemOf(proposal, conversations), unreadable)
        .filter(({ sessionId }) => sessionId === null || !conversations.get(sessionId)!.archivedAt);
    },
    read: (itemId) => {
      const proposal = find(itemId);
      return proposal && itemOf(proposal, conversationsOf([proposal]));
    },
    detail: async (itemId) => find(itemId),
    check: (itemId, answer) => {
      const proposal = require(itemId);
      if (proposal.status !== 'pending') throw new SourceRefusal('already_answered', 'The proposal is already decided');
      if (answer.action === 'reject') return;
      if (proposal.secretFindings.length > 0 && answer.acknowledgeSecrets !== true) {
        throw new SourceRefusal('secret_acknowledgement_required', 'Something in the proposal looks like a secret: check the listed places and confirm');
      }
      if (proposal.requiresUnseenConfirmation && answer.confirmUnseen !== true) {
        throw new SourceRefusal('unseen_updates_not_confirmed', 'The change touches automatic updates nobody has looked at: look at them and confirm');
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      const { id } = require(itemId);
      try {
        if (answer.action === 'reject') return await wiki.changes.reject(OPERATOR, id, Number(rev), answerId);
        const { confirmUnseen, acknowledgeSecrets } = answer;
        await wiki.changes.apply(OPERATOR, id, { revision: Number(rev), confirmUnseen, acknowledgeSecrets }, answerId);
      } catch (err) {
        throw refusalOf(err);
      }
    },
  };
}
