// Every change of the wiki: propose, apply, reject, revert, review. Access is checked here, at the entrance.
import { randomBytes } from 'node:crypto';
import { decideAutoApply } from './autoApply';
import { isValidPageId, parsePage, serializePage, versionOf } from './pageFormat';
import { assertNoSecret, proposedPage, refusedChanges, today } from './proposalPage';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { normalizeText } from './textNormalize';
import type { WikiJournal } from './WikiJournal';
import { parseWikiInput, proposalInputSchema } from './wikiSchemas';
import type { ProposalRecord } from './wikiRecords';
import type { WikiRepositoryState } from './WikiRepositoryState';
import { assertOperator, GLOBAL_FOLDER, type WikiScopes } from './wikiScope';
import { WikiError, type PageContent, type ProposalInput, type ProposalResult, type WikiAccess, type WikiScope } from './wikiTypes';

const pageChanged = (): WikiError => new WikiError(409, 'page_changed', 'The page changed since it was read: read it again and submit again');

function isWrittenAgainst(proposal: ProposalRecord, current: PageContent | null): boolean {
  const base = proposal.baseContent === null ? null : versionOf(parsePage(proposal.baseContent));
  return base === (current ? versionOf(current) : null);
}

interface Target {
  scope: WikiScope;
  folder: string;
  pageId: string;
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
    const target = { scope: input.scope, folder, pageId };
    return this.state.write(async () => {
      const current = this.readCurrent(folder, pageId, input.baseVersion);
      const proposed = this.validate(target, current, input);
      const manualReasons = this.manualReasons(target, current, proposed, input);
      const proposalId = this.store.insertProposal({
        folder, pageId, manualReasons,
        baseContent: current ? serializePage(current) : null,
        content: serializePage(proposed),
        provenance: { ...input.provenance, external: input.provenance.external ?? true },
      });
      const autoApplied = manualReasons.length === 0;
      const content = serializePage({ ...proposed, autoUpdated: true });
      const operationId = autoApplied
        ? await this.journal.execute({ folder, pageId, kind: 'apply', proposalId, auto: true, content })
        : null;
      return { proposalId, pageId, autoApplied, operationId, manualReasons };
    });
  }

  async apply(access: WikiAccess, proposalId: number, now = new Date()): Promise<{ operationId: number }> {
    assertOperator(access);
    return this.state.write(async () => {
      const proposal = this.pending(proposalId);
      const current = this.state.readPage(proposal.folder, proposal.pageId);
      const base = proposal.baseContent === null ? null : parsePage(proposal.baseContent);
      if ((current && versionOf(current)) !== (base && versionOf(base))) {
        this.store.setProposalStatus(proposalId, 'stale');
        throw pageChanged();
      }
      const content = serializePage({ ...parsePage(proposal.content), reviewedOn: today(now), autoUpdated: current?.autoUpdated === true });
      const operationId = await this.journal.execute({ folder: proposal.folder, pageId: proposal.pageId, kind: 'apply', proposalId, content });
      return { operationId };
    });
  }

  async reject(access: WikiAccess, proposalId: number): Promise<void> {
    assertOperator(access);
    await this.state.write(async () => {
      this.pending(proposalId);
      this.store.setProposalStatus(proposalId, 'rejected');
    });
  }

  /** Takes one applied change back, when nothing has changed the page since. */
  async revert(access: WikiAccess, operationId: number): Promise<{ operationId: number }> {
    assertOperator(access);
    return this.state.write(async () => {
      const target = this.store.findOperation(operationId);
      if (!target || target.kind !== 'apply' || target.status !== 'done' || !this.scopes.scopeOf(target.folder)) {
        throw new WikiError(404, 'operation_not_found', 'There is no applied change with this number');
      }
      if (target.revertedAt) throw new WikiError(409, 'already_reverted', 'This change was already reverted');
      const current = this.state.readPage(target.folder, target.pageId);
      if (!current || target.afterContent === null || versionOf(current) !== versionOf(parsePage(target.afterContent))) throw pageChanged();
      const unreviewed = this.store.unreviewedAuto(target.folder, target.pageId).some((op) => op.id !== operationId);
      const content = target.beforeContent === null ? null : serializePage({ ...parsePage(target.beforeContent), autoUpdated: unreviewed });
      const id = await this.journal.execute({ folder: target.folder, pageId: target.pageId, kind: 'revert', targetOperationId: operationId, content });
      return { operationId: id };
    });
  }

  /** A person looked the page over: the automatic updates are accepted and the review date is today. */
  async review(access: WikiAccess, scope: WikiScope, pageId: string, now = new Date()): Promise<void> {
    assertOperator(access);
    const folder = this.scopes.folderOf(access, scope);
    await this.state.write(async () => {
      const current = isValidPageId(pageId) ? this.state.readPage(folder, pageId) : null;
      if (!current) throw new WikiError(404, 'page_not_found', 'There is no such page');
      const content = serializePage({ ...current, reviewedOn: today(now), autoUpdated: false });
      await this.journal.execute({ folder, pageId, kind: 'review', content });
    });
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

  private validate(target: Target, current: PageContent | null, input: ProposalInput): PageContent {
    const proposed = proposedPage(current, input);
    if (proposed.locked && !(target.scope.type === 'global' && proposed.kind === 'rule')) {
      throw new WikiError(400, 'lock_not_allowed', 'Only a global rule can be locked');
    }
    if (current && versionOf(current) === versionOf(proposed)) throw new WikiError(400, 'no_change', 'The proposal changes nothing');
    assertNoSecret(current, proposed, input);
    return proposed;
  }

  private manualReasons(target: Target, current: PageContent | null, proposed: PageContent, input: ProposalInput): string[] {
    const { folder, pageId } = target;
    const title = normalizeText(proposed.title).trim();
    return decideAutoApply({
      settings: this.store.getSettings(),
      scopeType: target.scope.type,
      current,
      proposed,
      otherPendingOnPage: this.store.proposalsOfPage(folder, pageId, 'pending').some((p) => isWrittenAgainst(p, current)),
      // A global change is a person's anyway; looking at the projects for it would only tell a session about them.
      sameTitleInOtherScope: folder !== GLOBAL_FOLDER
        && this.index.list([GLOBAL_FOLDER]).some((page) => normalizeText(page.title).trim() === title),
      declaredConflict: input.conflict === true,
      refusedChanges: refusedChanges(this.store.revertedOperations(folder, pageId), this.store.proposalsOfPage(folder, pageId, 'rejected')),
    });
  }

  private pending(proposalId: number): ProposalRecord {
    const proposal = this.store.findProposal(proposalId);
    if (!proposal || !this.scopes.scopeOf(proposal.folder)) throw new WikiError(404, 'proposal_not_found', 'There is no such proposal');
    if (proposal.status !== 'pending') throw new WikiError(409, 'not_pending', `The proposal is already ${proposal.status}`);
    return proposal;
  }
}
