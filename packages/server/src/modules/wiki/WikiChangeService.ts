// Proposals: propose, apply, reject. Access is checked here, at the entrance.
import { randomBytes } from 'node:crypto';
import { decideAutoApply } from './autoApply';
import { isValidPageId, parsePage, serializePage, versionOf } from './pageFormat';
import { seenAfterPersonChange } from './pageSeen';
import { inspectProposal, proposedPage, today } from './proposalPage';
import { rebasePending } from './proposalRebase';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { normalizeText } from './textNormalize';
import type { WikiJournal } from './WikiJournal';
import type { ProposalRecord } from './wikiRecords';
import type { WikiRepositoryState } from './WikiRepositoryState';
import { assertOperator, GLOBAL_FOLDER, type WikiScopes } from './wikiScope';
import { parseWikiInput, proposalInputSchema } from './wikiSchemas';
import { WikiError, type PageContent, type ProposalInput, type ProposalResult, type ProposalStatus, type WikiAccess, type WikiScope } from './wikiTypes';

/** How many proposals of one conversation may wait for a person at once. */
export const SESSION_PENDING_LIMIT = 20;

export const pageChanged = (): WikiError => new WikiError(409, 'page_changed', 'The page changed since it was read: read it again and submit again');

interface Draft {
  scope: WikiScope;
  folder: string;
  pageId: string;
  current: PageContent | null;
  proposed: PageContent;
}

export interface ApplyOptions {
  /** The revision of the proposal the person looked at. */
  revision: number;
  /** The person saw the automatic updates that the change cannot be told apart from (they are in the difference). */
  confirmUnseen?: boolean | undefined;
  /** The person saw what looks like a secret and lets it in. */
  acknowledgeSecrets?: boolean | undefined;
}

/** A conversation's own word is not taken for which one it is, and it counts as having read outside material: that cannot be checked. */
function provenanceOf(access: WikiAccess, given: ProposalInput['provenance']): ProposalInput['provenance'] {
  if (access.role === 'session') return { ...given, sessionId: String(access.sessionId), external: true };
  return { ...given, external: given.external ?? true };
}

export class WikiChangeService {
  constructor(
    private readonly state: WikiRepositoryState,
    private readonly store: SqliteWikiRepository,
    private readonly index: SqliteWikiIndexRepository,
    private readonly journal: WikiJournal,
    private readonly scopes: WikiScopes,
  ) {}

  /** Records the proposal and, only when every rule of `decideAutoApply` allows it, applies it at once. */
  async propose(access: WikiAccess, raw: ProposalInput): Promise<ProposalResult> {
    const input = parseWikiInput(proposalInputSchema, raw);
    const folder = this.scopes.folderOf(access, input.scope);
    const pageId = input.pageId ?? `page-${randomBytes(5).toString('hex')}`;
    if (!isValidPageId(pageId)) throw new WikiError(400, 'invalid_page_id', 'A page id is lower-case letters, digits and hyphens');
    return this.state.write(async () => {
      // The write may have waited for another one; from here to the proposal being written down nothing waits.
      if (access.role === 'session' && !access.isCurrent()) throw new WikiError(403, 'key_revoked', 'The key of this conversation is no longer good');
      this.assertRoomForMore(access);
      const current = this.readCurrent(folder, pageId, input.baseVersion);
      const proposed = this.validate(input.scope, current, input);
      const findings = inspectProposal(current, proposed, input);
      const draft = { scope: input.scope, folder, pageId, current, proposed };
      const rules = this.manualReasons(draft, input, findings.length > 0);
      // Asking for no automatic update can only make it stricter.
      const manualReasons = input.autoApply === false ? [...rules, 'manual_requested'] : rules;
      const proposalId = this.store.insertProposal({
        folder, pageId, manualReasons, conflict: input.conflict, secretFindings: findings,
        baseContent: current ? serializePage(current) : null,
        content: serializePage(proposed),
        provenance: provenanceOf(access, input.provenance),
      });
      const autoApplied = manualReasons.length === 0;
      const operationId = autoApplied ? await this.applyByItself(draft, proposalId) : null;
      return { proposalId, pageId, autoApplied, operationId, manualReasons };
    });
  }

  /** `answerId`: of a held answer, taken once however often it comes; null when a person applies it directly. */
  async apply(
    access: WikiAccess, proposalId: number, options: ApplyOptions, answerId: string | null, now = new Date(),
  ): Promise<{ operationId: number }> {
    assertOperator(access);
    return this.state.write(async () => {
      if (this.wasDecidedBy(proposalId, answerId, 'applied')) return { operationId: this.store.appliedOperationOf(proposalId) };
      const proposal = this.pending(proposalId);
      const { folder, pageId } = proposal;
      const current = this.state.readPage(folder, pageId);
      this.assertStillApplies(proposal, current, options);
      const unseen = this.store.unreviewedAuto(folder, pageId).length > 0;
      const page = { ...parsePage(proposal.content), reviewedOn: today(now), autoUpdated: unseen };
      const apart = seenAfterPersonChange(
        this.store.pageState(folder, pageId).seenContent, current && serializePage(current), serializePage(page), unseen,
      );
      if (apart === null && options.confirmUnseen !== true) {
        throw new WikiError(409, 'unseen_updates_not_confirmed', 'The change touches automatic updates nobody has looked at: look at them and confirm');
      }
      // Confirmed: the whole result has been seen, and the automatic updates with it.
      const content = serializePage(apart === null ? { ...page, autoUpdated: false } : page);
      // Written before the change: one cut short is finished at the next start, and the same answer finds it done.
      this.store.setAnswerId(proposalId, answerId);
      const operationId = await this.journal.execute({ folder, pageId, kind: 'apply', proposalId, content, seenAfter: apart ?? content });
      return { operationId };
    });
  }

  /**
   * A refusal stops automatic updates of the page until a person allows them again. A proposal that can no longer be
   * applied is only put away, by a person directly. `revision`: the one looked at, when it is to be compared.
   */
  async reject(access: WikiAccess, proposalId: number, revision: number | null, answerId: string | null): Promise<void> {
    assertOperator(access);
    await this.state.write(async () => {
      if (this.wasDecidedBy(proposalId, answerId, 'rejected')) return;
      const status = this.store.findProposal(proposalId)?.status;
      if (answerId === null && (status === 'stale' || status === 'failed')) {
        this.store.setProposalStatus(proposalId, 'rejected');
        return;
      }
      const proposal = this.pending(proposalId);
      if (revision !== null) this.assertRevision(proposal, revision);
      const { folder, pageId } = proposal;
      this.store.transaction(() => {
        this.store.setAnswerId(proposalId, answerId);
        this.store.setProposalStatus(proposalId, 'rejected');
        this.store.setAutoBlocked(folder, pageId, true);
      });
    });
  }

  /** Asked inside the write, so that calls arriving together cannot all pass. */
  private assertRoomForMore(access: WikiAccess): void {
    if (access.role !== 'session' || this.store.countPendingOfSession(String(access.sessionId)) < SESSION_PENDING_LIMIT) return;
    throw new WikiError(409, 'too_many_pending', `${SESSION_PENDING_LIMIT} proposals of this conversation are already waiting for a person: propose again after they are decided`);
  }

  private applyByItself(draft: Draft, proposalId: number): Promise<number> {
    const content = serializePage({ ...draft.proposed, autoUpdated: true });
    return this.journal.execute({ folder: draft.folder, pageId: draft.pageId, kind: 'apply', proposalId, auto: true, content });
  }

  private assertStillApplies(proposal: ProposalRecord, current: PageContent | null, options: ApplyOptions): void {
    const base = proposal.baseContent === null ? null : parsePage(proposal.baseContent);
    if ((current && versionOf(current)) !== (base && versionOf(base))) {
      // Changed by hand: move the proposal onto the page as it is, for the person to look again.
      rebasePending(this.store, proposal.folder, proposal.pageId, current);
      throw pageChanged();
    }
    this.assertRevision(proposal, options.revision);
    if (proposal.secretFindings.length > 0 && options.acknowledgeSecrets !== true) {
      throw new WikiError(409, 'secret_acknowledgement_required', 'Something in the proposal looks like a secret: check the listed places and confirm');
    }
  }

  private assertRevision(proposal: ProposalRecord, revision: number): void {
    if (revision !== proposal.revision) {
      throw new WikiError(409, 'proposal_changed', 'The proposal was moved onto a newer page: look at the difference again');
    }
  }

  /** Whether this held answer already brought the proposal to that status. */
  private wasDecidedBy(proposalId: number, answerId: string | null, status: ProposalStatus): boolean {
    if (answerId === null) return false;
    const proposal = this.store.findProposal(proposalId);
    return proposal?.answerId === answerId && proposal.status === status;
  }

  private readCurrent(folder: string, pageId: string, baseVersion: string | undefined): PageContent | null {
    const current = this.state.readPage(folder, pageId);
    if (!current) {
      if (baseVersion !== undefined) throw pageChanged();
      return null;
    }
    if (baseVersion === undefined) throw new WikiError(409, 'page_exists', 'The page exists: propose a change with its version');
    if (versionOf(current) !== baseVersion) throw pageChanged();
    return current;
  }

  private validate(scope: WikiScope, current: PageContent | null, input: ProposalInput): PageContent {
    const proposed = proposedPage(current, input);
    if (proposed.locked && !(scope.type === 'global' && proposed.kind === 'rule')) {
      throw new WikiError(400, 'lock_not_allowed', 'Only a global rule can be locked');
    }
    if (current && versionOf(current) === versionOf(proposed)) throw new WikiError(400, 'no_change', 'The proposal changes nothing');
    return proposed;
  }

  private manualReasons(draft: Draft, input: ProposalInput, possibleSecret: boolean): string[] {
    const { folder, pageId, current, proposed } = draft;
    const { seenContent, autoBlocked } = this.store.pageState(folder, pageId);
    return decideAutoApply({
      settings: this.store.getSettings(),
      scopeType: draft.scope.type,
      current,
      seen: seenContent === null ? null : parsePage(seenContent),
      proposed,
      blocked: autoBlocked,
      otherPendingOnPage: this.store.pendingOfPage(folder, pageId).length > 0,
      sameTitleElsewhere: this.hasSameTitle(folder, pageId, proposed.title),
      conflict: input.conflict,
      possibleSecret,
    });
  }

  /** Another page of this wiki, or of the global one, under the same title. */
  private hasSameTitle(folder: string, pageId: string, title: string): boolean {
    const wanted = normalizeText(title).trim();
    return this.index.list([...new Set([folder, GLOBAL_FOLDER])])
      .some((page) => (page.folder !== folder || page.pageId !== pageId) && normalizeText(page.title).trim() === wanted);
  }

  private pending(proposalId: number): ProposalRecord {
    const proposal = this.store.findProposal(proposalId);
    if (!proposal || !this.scopes.scopeOf(proposal.folder)) throw new WikiError(404, 'proposal_not_found', 'There is no such proposal');
    if (proposal.status === 'stale') throw pageChanged();
    if (proposal.status !== 'pending') throw new WikiError(409, 'not_pending', `The proposal is already ${proposal.status}`);
    return proposal;
  }
}
