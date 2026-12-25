// Every read of the wiki (and its settings). Access is checked here, at the entrance.
import { changedLines, diffLines } from './lineDiff';
import { isValidPageId, parsePage, versionOf } from './pageFormat';
import type { IndexedPage, SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { normalizeText } from './textNormalize';
import type { ProposalRecord } from './wikiRecords';
import type { WikiRepositoryState } from './WikiRepositoryState';
import { assertOperator, GLOBAL_FOLDER, type WikiScopes } from './wikiScope';
import { buildToc } from './wikiToc';
import { WikiError, type PageContent, type ProposalStatus, type WikiAccess, type WikiScope, type WikiSettings, type WikiStatus } from './wikiTypes';
import type { HistoryEntry, PageSummary, PageView, ProposalDetail, ProposalView, SearchHit } from './wikiViews';

export const SEARCH_DEFAULT_LIMIT = 20;
const SNIPPET_LENGTH = 160;
const MAX_TERMS = 10;

/** The first line that holds a term, else the start of the body. */
function snippetOf(body: string, terms: string[]): string {
  const lines = body.split('\n').filter((l) => l.trim() !== '');
  const hit = lines.find((line) => terms.some((term) => normalizeText(line).includes(term)));
  return [...(hit ?? lines[0] ?? '')].slice(0, SNIPPET_LENGTH).join('');
}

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
    const terms = normalizeText(query.q).split(/\s+/).filter((t) => t !== '').slice(0, MAX_TERMS);
    if (terms.length === 0) return [];
    const inTitle = (page: IndexedPage): number => Number(terms.every((t) => normalizeText(page.title).includes(t)));
    return this.index.search(folders, terms)
      .sort((a, b) => priorityOf(a) - priorityOf(b) || inTitle(b) - inTitle(a) || a.title.localeCompare(b.title))
      .slice(0, query.limit ?? SEARCH_DEFAULT_LIMIT)
      .map((page) => ({ ...this.summary(page), snippet: snippetOf(page.body, terms) }));
  }

  async readPage(access: WikiAccess, scope: WikiScope, pageId: string): Promise<PageView> {
    const folder = this.scopes.folderOf(access, scope);
    await this.state.assertAvailable();
    const page: PageContent | null = isValidPageId(pageId) ? this.state.readPage(folder, pageId) : null;
    if (!page) throw new WikiError(404, 'page_not_found', 'There is no such page');
    const bodyOf = (content: string | null): string => (content === null ? '' : parsePage(content).body);
    const unreviewedChanges = this.store.unreviewedAuto(folder, pageId).map((op) => ({
      operationId: op.id,
      addedLines: changedLines(bodyOf(op.beforeContent), bodyOf(op.afterContent)).added,
    }));
    const summary = this.summary({ ...page, folder, pageId, version: versionOf(page) });
    return { ...summary, source: page.source, body: page.body, unreviewedChanges };
  }

  async listProposals(access: WikiAccess, query: { status?: ProposalStatus | undefined; projectId?: number | undefined }): Promise<ProposalView[]> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access, query.projectId);
    await this.state.assertAvailable();
    return this.store.listProposals(folders, query.status).map((p) => this.proposalView(p));
  }

  async getProposal(access: WikiAccess, id: number): Promise<ProposalDetail> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access);
    await this.state.assertAvailable();
    const proposal = this.store.findProposal(id);
    if (!proposal || !folders.includes(proposal.folder)) throw new WikiError(404, 'proposal_not_found', 'There is no such proposal');
    return { ...this.proposalView(proposal), diff: diffLines(proposal.baseContent ?? '', proposal.content) };
  }

  async history(access: WikiAccess, query: { projectId?: number | undefined; pageId?: string | undefined }): Promise<HistoryEntry[]> {
    assertOperator(access);
    const folders = this.scopes.visibleFolders(access, query.projectId);
    await this.state.assertAvailable();
    return this.store.history(folders, query.pageId).map((op) => ({
      operationId: op.id,
      scope: this.scopes.scopeOf(op.folder)!,
      pageId: op.pageId,
      kind: op.kind,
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
    this.store.updateSettings(settings);
  }

  private summary(page: PageContent & { folder: string; pageId: string; version: string }): PageSummary {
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

  private proposalView(p: ProposalRecord): ProposalView {
    return {
      id: p.id,
      scope: this.scopes.scopeOf(p.folder)!,
      pageId: p.pageId,
      title: parsePage(p.content).title,
      status: p.status,
      isNewPage: p.baseContent === null,
      provenance: p.provenance,
      external: p.provenance.external === true,
      manualReasons: p.manualReasons,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt,
    };
  }
}
