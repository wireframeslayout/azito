// The shared state of the two services: is the wiki usable, and one writer at a time.
import { KeyedMutex } from '../../shared/keyedMutex';
import { CommandSpawnError } from '../../shared/exec/commandSpec';
import { parsePage } from './pageFormat';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import { pagePath, type WikiFiles } from './WikiFiles';
import type { WikiGit } from './WikiGit';
import type { WikiJournal } from './WikiJournal';
import type { WikiScopes } from './wikiScope';
import { WikiError, type PageContent, type WikiStatus } from './wikiTypes';

export class WikiRepositoryState {
  private readonly mutex = new KeyedMutex();
  private opening: Promise<WikiStatus> | null = null;

  constructor(
    private readonly git: WikiGit,
    private readonly files: WikiFiles,
    private readonly journal: WikiJournal,
    private readonly index: SqliteWikiIndexRepository,
    private readonly scopes: WikiScopes,
    private readonly log: { warn(message: string): void },
  ) {}

  /** Opens the repository, finishes interrupted changes and rebuilds the index. Never throws: a failure closes the feature. */
  status(): Promise<WikiStatus> {
    this.opening ??= this.open();
    return this.opening;
  }

  private async open(): Promise<WikiStatus> {
    try {
      await this.git.open();
      await this.journal.reconcile();
      this.rebuildIndex();
      return { available: true };
    } catch (err) {
      const missing = err instanceof CommandSpawnError && err.code === 'ENOENT';
      const reason = missing ? 'Git was not found on the hub. Install Git to use the wiki.' : (err as Error).message;
      this.log.warn(`[wiki] unavailable: ${reason}`);
      this.opening = null; // tried again at the next use: git may have been installed meanwhile
      return { available: false, reason };
    }
  }

  async assertAvailable(): Promise<void> {
    const status = await this.status();
    if (!status.available) throw new WikiError(501, 'wiki_unavailable', status.reason ?? 'The wiki is unavailable');
  }

  /** Runs `work` alone, after anything left unfinished has been settled. */
  async write<T>(work: () => Promise<T>): Promise<T> {
    await this.assertAvailable();
    return this.mutex.withLock('wiki', async () => {
      await this.journal.reconcile();
      return work();
    });
  }

  /** The page as its file says, or null. */
  readPage(folder: string, pageId: string): PageContent | null {
    const text = this.files.read(pagePath(folder, pageId));
    return text === null ? null : parsePage(text);
  }

  private rebuildIndex(): void {
    const pages = this.scopes.allFolders().flatMap((folder) => this.files.listPageIds(folder).flatMap((pageId) => {
      try {
        const page = this.readPage(folder, pageId);
        return page ? [{ folder, pageId, page }] : [];
      } catch (err) {
        this.log.warn(`[wiki] ${pagePath(folder, pageId)} is not a readable page: ${(err as Error).message}`);
        return [];
      }
    }));
    this.index.replaceAll(pages);
  }
}
