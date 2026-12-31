// Every read of the wiki (and its settings). Access is checked here, at the entrance.
import { annotatedDiff, changedLines } from '@azito/shared';
import { isValidPageId, parsePage, serializePage, versionOf } from './pageFormat';
import { seenAfterPersonChange } from './pageSeen';
import { readEach, unreadableWarner, type Unreadable } from '../../shared/readEach';
import { isSentence, piecesOf, rankPartial } from './partialSearch';
import type { IndexedPage, SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { normalizeText } from './textNormalize';
import type { ProposalRecord } from './wikiRecords';
import type { WikiRepositoryState } from './WikiRepositoryState';
import { toProposal } from './wikiRows';
import { assertOperator, GLOBAL_FOLDER, type WikiScopes } from './wikiScope';
import { buildToc } from './wikiToc';
import { WikiError, type PageContent, type ProposalStatus, type WikiAccess, type WikiScope, type WikiSettings, type WikiStatus } from './wikiTypes';
import type { HistoryEntry, PageSummary, PageView, ProposalDetail, ProposalView, RevertPreview, SearchHit, SessionProposal } from './wikiViews';

type ActivityProposal =
    | { id: number; sessionId: number; scope: WikiScope; pageId: string; title: string; status: 'pending' | 'applied' | 'rejected' | 'stale' | 'failed'; createdAt: string; decidedAt: string | null; activityKind: 'wiki_proposed' | 'wiki_applied'; activityAt: string }
    | { id: number; activityKind: 'wiki_proposed' | 'wiki_applied'; at: string; unreadable: true };

export const SEARCH_DEFAULT_LIMIT = 20;
const MAX_TERMS = 10;
/** A query is split at spaces and at Japanese punctuation. */
const TERM_SEPARATORS = /[\s、。「」『』【】・]+/;

/** Locked global rules first, then the project, then the global wiki. */
function priorityOf(page: { folder: string; locked: boolean }): number {
  if (page.folder !== GLOBAL_FOLDER) return 1;
  return page.locked ? 0 : 2;
}

export class WikiQueryService {
  constructor(
    private readonly state: WikiRepositoryState,
    private readonly store: SqliteWikiRepository,
    private readonly index: SqliteWikiIndexRepository,
    private readonly scopes: WikiScopes,
    private readonly log: { warn(message: string): void },
  ) {}

  status(): Promise<WikiStatus> {
    return this.state.status();
  }

  async listPages(access: WikiAccess, projectId?: number): Promise<PageSummary[]> {
    const folders = this.scopes.visibleFolders(access, projectId);
    await this.state.assertAvailable();
    return this.index.list(folders).sort((a, b) => priorityOf(a) - priorityOf(b)).map((page) => this.summary(page));
  }

  async search(access: WikiAccess, query: { q: string; projectId?: number | undefined; limit?: number | undefined }): Promise<SearchHit[]> {
    const folders = this.scopes.visibleFolders(access, query.projectId);
    await this.state.assertAvailable();
    const limit = query.limit ?? SEARCH_DEFAULT_LIMIT;
    const exact = this.exactSearch(folders, query.q, limit);
    // A sentence rarely stands in a page word for word: offer what shares the most with it, and say so.
    return exact.length > 0 || !isSentence(query.q) ? exact : this.partialSearch(folders, query.q, limit);
  }

  private exactSearch(folders: string[], query: string, limit: number): SearchHit[] {
    const terms = normalizeText(query).split(TERM_SEPARATORS).filter((t) => t !== '').slice(0, MAX_TERMS);
    if (terms.length === 0) return [];
    const inTitle = (page: IndexedPage): number => Number(terms.every((t) => normalizeText(page.title).includes(t)));
    return this.index.search(folders, terms)
      .sort((a, b) => priorityOf(a) - priorityOf(b) || inTitle(b) - inTitle(a) || a.title.localeCompare(b.title))
      .slice(0, limit)
      .map((page) => ({ ...this.summary(page), match: 'all' as const, snippet: this.snippet(page, terms) }));
  }

  /** Best first; the priority of the scopes only settles equal scores, so that a weak match never hides the right page. */
  private partialSearch(folders: string[], query: string, limit: number): SearchHit[] {
    const pieces = piecesOf(query);
    return rankPartial(this.index.candidates(folders, pieces), pieces)
      .sort((a, b) => b.score - a.score || priorityOf(a.page.page) - priorityOf(b.page.page))
      .slice(0, limit)
      .map(({ page: { page } }) => ({ ...this.summary(page), match: 'partial' as const, snippet: this.snippet(page, pieces) }));
  }

  private snippet(page: IndexedPage, terms: string[]): string {
    // Longer terms tell more about where to look.
    return this.index.snippet(page.rowid, [...terms].sort((a, b) => b.length - a.length));
  }

  async readPage(access: WikiAccess, scope: WikiScope, pageId: string): Promise<PageView> {
    const folder = this.scopes.folderOf(access, scope);
    await this.state.assertAvailable();
    const page: PageContent | null = isValidPageId(pageId) ? this.state.readPage(folder, pageId) : null;
    if (!page) throw new WikiError(404, 'page_not_found', 'There is no such page');
    const bodyOf = (content: string | null): string => (content === null ? '' : parsePage(content).body);
    const unreviewedChanges = this.store.unreviewedAuto(folder, pageId).map((op) => {
      const { added, removed } = changedLines(bodyOf(op.beforeContent), bodyOf(op.afterContent));
      return { operationId: op.id, addedLines: added, removedLines: removed };
    });
    const { seenContent, autoBlocked } = this.store.pageState(folder, pageId);
    return {
      ...this.summary({ ...page, folder, pageId, version: versionOf(page) }),
      source: page.source,
      body: page.body,
      unreviewedChanges,
      changesSinceSeen: unreviewedChanges.length > 0 ? annotatedDiff(bodyOf(seenContent), page.body) : [],
      autoApplyBlocked: autoBlocked,
    };
  }

  async listProposals(access: WikiAccess, query: { status?: ProposalStatus | undefined; projectId?: number | undefined }): Promise<ProposalView[]> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access, query.projectId);
    await this.state.assertAvailable();
    return this.store.listProposals(folders, query.status).map((p) => this.proposalView(p));
  }

  private readonly unreadableProposal = unreadableWarner('Wiki proposal', (message) => this.log.warn(message));

  /**
   * From the database alone, whatever state the page files are in, with the times in ISO 8601. A proposal that cannot be
   * read is left out, so that one of them never hides the rest; it is told of once, without any of what is stored.
   */
  sessionProposals(access: WikiAccess, sessionIds: number[]): SessionProposal[] {
    assertOperator(access);
    const rows = this.store.standingRowsOfSessions(sessionIds.map(String));
    const scopes = this.scopes.scopesByFolder();
    // `datetime('now')` writes UTC without saying so.
    const toIso = (time: string): string => new Date(time.includes('T') ? time : `${time.replace(' ', 'T')}Z`).toISOString();
    // The folder of a project that was deleted has no scope: nothing is broken.
    return readEach(rows.filter((row) => scopes.has(row.folder)), (row) => {
      const scope = scopes.get(row.folder)!;
      const { id, pageId, title, createdAt, decidedAt } = this.proposalView(toProposal(row), scope);
      const status = row.status as SessionProposal['status'];
      const times = { createdAt: toIso(createdAt), decidedAt: decidedAt === null ? null : toIso(decidedAt) };
      return { id, sessionId: Number(row.session_id), scope, pageId, title, status, ...times };
    }, this.unreadableProposal);
  }

  /** A bounded projection for thread history; it never reads proposal metadata that the event cannot show. */
  sessionActivityProposals(access: WikiAccess, sessionIds: number[], before: { at: string; kind: string; sourceId: number } | null, limit: number): ActivityProposal[] {
    assertOperator(access);
    const scopes = this.scopes.scopesByFolder();
    const rows = this.store.activityRowsOfSessions(sessionIds.map(String), before, limit);
    return rows.map((row): ActivityProposal => {
      const scope = scopes.get(row.folder);
      if (!scope) return { id: row.id, activityKind: row.activity_kind as 'wiki_proposed' | 'wiki_applied', at: row.at ?? '', unreadable: true };
      try {
        if (!row.at) throw new Error('Invalid proposal timestamp');
        const at = new Date(row.at).toISOString();
        return { id: row.id, sessionId: Number(row.session_id), scope, pageId: row.page_id, title: parsePage(row.content).title,
          status: row.status, createdAt: at, decidedAt: at, activityKind: row.activity_kind as 'wiki_proposed' | 'wiki_applied', activityAt: at };
      } catch (err) {
        this.unreadableProposal(row.id, err);
        return { id: row.id, activityKind: row.activity_kind as 'wiki_proposed' | 'wiki_applied', at: row.at ?? '', unreadable: true };
      }
    });
  }

  async getProposal(access: WikiAccess, id: number): Promise<ProposalDetail> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access);
    await this.state.assertAvailable();
    const proposal = this.store.findProposal(id);
    if (!proposal || !folders.includes(proposal.folder)) throw new WikiError(404, 'proposal_not_found', 'There is no such proposal');
    return { ...this.proposalView(proposal), ...this.proposalDiff(proposal) };
  }

  /** The proposals that wait for a person, oldest first. Only the database is read, so that it can be asked at any time. */
  pendingProposals(unreadable: Unreadable): Array<ProposalView & Pick<ProposalDetail, 'requiresUnseenConfirmation'>> {
    const scopes = this.scopes.scopesByFolder();
    // A folder has no `/`, so the two cannot run into each other.
    const seen = new Map(this.store.seenOfUnreviewedPages().map((p) => [`${p.folder}/${p.pageId}`, p.seenContent]));
    return readEach(this.store.pendingRowsIn([...scopes.keys()]), (row) => {
      const p = toProposal(row);
      const requiresUnseenConfirmation = this.requiresUnseenConfirmation(p, seen.get(`${p.folder}/${p.pageId}`) ?? null);
      return { ...this.proposalView(p, scopes.get(p.folder)!), requiresUnseenConfirmation };
    }, unreadable);
  }

  /** `getProposal` from the database alone; null when there is none, or its project is gone. */
  proposalById(id: number): ProposalDetail | null {
    const proposal = this.store.findProposal(id);
    const scope = proposal && this.scopes.scopeOf(proposal.folder);
    if (!proposal || !scope) return null;
    return { ...this.proposalView(proposal, scope), ...this.proposalDiff(proposal) };
  }

  /**
   * Whether the change cannot be told apart from automatic updates nobody has looked at. `seenContent`: what a person last
   * saw of the page, null when there are no such updates.
   */
  private requiresUnseenConfirmation({ status, baseContent, content }: ProposalRecord, seenContent: string | null): boolean {
    if (status !== 'pending' || baseContent === null || seenContent === null) return false;
    return seenAfterPersonChange(seenContent, baseContent, content, true) === null;
  }

  /**
   * The difference a person is asked to judge. When the change cannot be told apart from automatic updates nobody has
   * looked at, it starts from what was last seen, and those updates are listed by themselves too.
   */
  private proposalDiff(p: ProposalRecord): Pick<ProposalDetail, 'diff' | 'requiresUnseenConfirmation' | 'unseenChanges'> {
    const { folder, pageId, baseContent, content } = p;
    const seenContent = this.store.unreviewedAuto(folder, pageId).length > 0 ? this.store.pageState(folder, pageId).seenContent : null;
    if (this.requiresUnseenConfirmation(p, seenContent)) {
      // The mark of an unseen update is the hub's, not a change of the page.
      const unmarked = (text: string): string => serializePage({ ...parsePage(text), autoUpdated: false });
      return {
        diff: annotatedDiff(unmarked(seenContent!), unmarked(content)),
        requiresUnseenConfirmation: true,
        unseenChanges: annotatedDiff(unmarked(seenContent!), unmarked(baseContent!)),
      };
    }
    return { diff: annotatedDiff(baseContent ?? '', content), requiresUnseenConfirmation: false, unseenChanges: [] };
  }

  /** What taking this change back would remove and bring back, before anyone does it. */
  async revertPreview(access: WikiAccess, operationId: number): Promise<RevertPreview> {
    assertOperator(access);
    await this.state.assertAvailable();
    const op = this.store.findOperation(operationId);
    if (!op || op.kind !== 'apply' || op.status !== 'done' || !this.scopes.scopeOf(op.folder)) {
      throw new WikiError(404, 'operation_not_found', 'There is no applied change with this number');
    }
    const current = this.state.readPage(op.folder, op.pageId);
    const revertible = !op.revertedAt && current !== null && op.afterContent !== null && versionOf(current) === versionOf(parsePage(op.afterContent));
    // The hub's mark and the review date are not what a person decides about.
    const content = (text: string | null): string => (text === null ? '' : serializePage({ ...parsePage(text), autoUpdated: false, reviewedOn: null }));
    return { revertible, diff: annotatedDiff(content(op.afterContent), content(op.beforeContent)) };
  }

  async history(access: WikiAccess, query: { projectId?: number | undefined; pageId?: string | undefined }): Promise<HistoryEntry[]> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access, query.projectId);
    await this.state.assertAvailable();
    return this.store.history(folders, query.pageId).map((op) => ({
      operationId: op.id,
      scope: this.scopes.scopeOf(op.folder)!,
      pageId: op.pageId,
      title: parsePage(op.afterContent ?? op.beforeContent!).title,
      kind: op.kind,
      status: op.status === 'conflict' ? 'conflict' as const : 'done' as const,
      auto: op.auto,
      reverted: op.revertedAt !== null,
      reviewed: op.reviewedAt !== null,
      commit: op.commitSha,
      createdAt: op.createdAt,
      proposalId: op.proposalId,
      provenance: op.proposalId === null ? null : this.store.findProposal(op.proposalId)!.provenance,
    }));
  }

  /** The short table of contents handed over when a conversation starts, at most `maxBytes` long. */
  async toc(access: WikiAccess, projectId: number, maxBytes: number): Promise<string> {
    return buildToc(await this.listPages(access, projectId), maxBytes);
  }

  getSettings(): WikiSettings {
    return this.store.getSettings();
  }

  updateSettings(access: WikiAccess, settings: WikiSettings): void {
    assertOperator(access);
    this.state.assertNotClosed();
    this.store.updateSettings(settings);
  }

  private summary(page: Omit<PageContent, 'body'> & { folder: string; pageId: string; version: string }): PageSummary {
    return {
      scope: this.scopes.scopeOf(page.folder)!,
      pageId: page.pageId,
      title: page.title,
      kind: page.kind,
      reviewedOn: page.reviewedOn,
      locked: page.locked,
      unreviewedAutoUpdate: page.autoUpdated,
      version: page.version,
    };
  }

  private proposalView(p: ProposalRecord, scope: WikiScope = this.scopes.scopeOf(p.folder)!): ProposalView {
    return {
      id: p.id,
      scope,
      pageId: p.pageId,
      title: parsePage(p.content).title,
      status: p.status,
      isNewPage: p.baseContent === null,
      provenance: p.provenance,
      external: p.provenance.external === true,
      manualReasons: p.manualReasons,
      conflict: p.conflict,
      secretFindings: p.secretFindings,
      revision: p.revision,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt,
    };
  }
}
