// What a person does with a page: looked at it, take an update back, take back everything not yet seen.
import { pageChanged } from './WikiChangeService';
import { isValidPageId, parsePage, serializePage, versionOf } from './pageFormat';
import { seenAfterPersonChange } from './pageSeen';
import { today } from './proposalPage';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import type { WikiJournal } from './WikiJournal';
import type { OperationRecord } from './wikiRecords';
import type { WikiRepositoryState } from './WikiRepositoryState';
import { assertOperator, type WikiScopes } from './wikiScope';
import { WikiError, type PageContent, type WikiAccess, type WikiScope } from './wikiTypes';

export class WikiPageService {
  constructor(
    private readonly state: WikiRepositoryState,
    private readonly store: SqliteWikiRepository,
    private readonly journal: WikiJournal,
    private readonly scopes: WikiScopes,
  ) {}

  /**
   * A person looked at the version of the page they name: its automatic updates are accepted and the review date is today.
   * `allowAuto` lets automatic updates in again after a refusal.
   */
  async review(access: WikiAccess, scope: WikiScope, pageId: string, options: { version: string; allowAuto?: boolean | undefined }, now = new Date()): Promise<void> {
    assertOperator(access);
    const folder = this.scopes.folderOf(access, scope);
    await this.state.write(async () => {
      const current = this.shown(folder, pageId, options.version);
      const content = serializePage({ ...current, reviewedOn: today(now), autoUpdated: false });
      await this.journal.execute({
        folder, pageId, kind: 'review', content, seenAfter: content,
        ...(options.allowAuto === true ? { autoApply: 'allow' as const } : {}),
      });
    });
  }

  /** Takes one applied change back, when nothing has changed the page since. */
  async revert(access: WikiAccess, operationId: number): Promise<{ operationId: number }> {
    assertOperator(access);
    return this.state.write(async () => {
      const target = this.revertible(operationId);
      const { folder, pageId } = target;
      const current = this.state.readPage(folder, pageId);
      if (!current || target.afterContent === null || versionOf(current) !== versionOf(parsePage(target.afterContent))) throw pageChanged();
      const unseen = this.store.unreviewedAuto(folder, pageId).filter((op) => op.id !== operationId).length > 0;
      const content = target.beforeContent === null ? null : serializePage({ ...parsePage(target.beforeContent), autoUpdated: unseen });
      const seen = this.store.pageState(folder, pageId).seenContent;
      // An automatic update was not part of what was seen; taking back a person's own change is, as far as it can be told
      // apart from the updates still unseen. Otherwise what was seen stays.
      const seenAfter = content === null || target.auto ? null : seenAfterPersonChange(seen, serializePage(current), content, unseen);
      const id = await this.journal.execute({
        folder, pageId, kind: 'revert', targetOperationId: operationId, content, autoApply: 'block',
        ...(seenAfter !== null ? { seenAfter } : {}),
      });
      return { operationId: id };
    });
  }

  /** Back to the page as a person last saw it, undoing every automatic update since. */
  async revertToSeen(access: WikiAccess, scope: WikiScope, pageId: string, options: { version: string }): Promise<{ operationId: number }> {
    assertOperator(access);
    const folder = this.scopes.folderOf(access, scope);
    return this.state.write(async () => {
      const current = this.shown(folder, pageId, options.version);
      const { seenContent } = this.store.pageState(folder, pageId);
      if (seenContent === null || this.store.unreviewedAuto(folder, pageId).length === 0) {
        throw new WikiError(409, 'nothing_to_revert', 'The page has no automatic update waiting to be looked at');
      }
      const content = serializePage({ ...parsePage(seenContent), reviewedOn: current.reviewedOn, autoUpdated: false });
      const operationId = await this.journal.execute({ folder, pageId, kind: 'revert', content, seenAfter: content, autoApply: 'block' });
      return { operationId };
    });
  }

  private shown(folder: string, pageId: string, version: string): PageContent {
    const current = isValidPageId(pageId) ? this.state.readPage(folder, pageId) : null;
    if (!current) throw new WikiError(404, 'page_not_found', 'There is no such page');
    if (versionOf(current) !== version) throw pageChanged();
    return current;
  }

  private revertible(operationId: number): OperationRecord {
    const target = this.store.findOperation(operationId);
    if (!target || target.kind !== 'apply' || target.status !== 'done' || !this.scopes.scopeOf(target.folder)) {
      throw new WikiError(404, 'operation_not_found', 'There is no applied change with this number');
    }
    if (target.revertedAt) throw new WikiError(409, 'already_reverted', 'This change was already reverted');
    return target;
  }
}
