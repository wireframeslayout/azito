// The shared state of the services: is the wiki usable, one writer at a time, and reading a page.
import { KeyedMutex } from '../../shared/keyedMutex';
import { CommandSpawnError } from '../../shared/exec/commandSpec';
import { parsePage } from './pageFormat';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { pagePath, type WikiFiles } from './WikiFiles';
import type { WikiGit } from './WikiGit';
import type { WikiJournal } from './WikiJournal';
import { withWikiLock } from './wikiLock';
import type { WikiScopes } from './wikiScope';
import { WikiError, type PageContent, type WikiStatus } from './wikiTypes';

export interface WikiStateDeps {
  git: WikiGit;
  files: WikiFiles;
  journal: WikiJournal;
  store: SqliteWikiRepository;
  index: SqliteWikiIndexRepository;
  scopes: WikiScopes;
  log: { warn(message: string): void };
  /** Told after anything that may have added, decided or moved a proposal; must not throw. */
  changed(): void;
}

export class WikiRepositoryState {
  private readonly mutex = new KeyedMutex();
  private opening: Promise<WikiStatus> | null = null;
  private readonly writing = new Set<Promise<unknown>>();
  private closed = false;

  constructor(private readonly deps: WikiStateDeps) {}

  /** Opens the repository, settles interrupted changes and rebuilds the index. Never throws: a failure closes the feature. */
  status(): Promise<WikiStatus> {
    if (this.closed) return Promise.resolve({ available: false, reason: 'The hub is shutting down' });
    this.opening ??= this.open();
    return this.opening;
  }

  private async open(): Promise<WikiStatus> {
    try {
      await withWikiLock(this.deps.files.root, async () => {
        const { isNew } = await this.deps.git.open();
        if (isNew && this.deps.store.hasFinishedOperations()) {
          this.deps.log.warn('[wiki] the git history was missing although changes were made before: a new one was started');
        }
        await this.settle();
        this.rebuildIndex();
      });
      this.deps.changed();
      return { available: true };
    } catch (err) {
      const missing = err instanceof CommandSpawnError && err.code === 'ENOENT';
      const reason = missing ? 'Git was not found on the hub. Install Git to use the wiki.' : (err as Error).message;
      this.deps.log.warn(`[wiki] unavailable: ${reason}`);
      this.opening = null; // tried again at the next use: git may have been installed meanwhile
      return { available: false, reason };
    }
  }

  /** At start: a ref lock stops writes, not reading. */
  private async settle(): Promise<void> {
    try {
      await this.deps.journal.reconcile();
    } catch (err) {
      if (!(err instanceof WikiError) || err.code !== 'wiki_git_locked') throw err;
      this.deps.log.warn(`[wiki] ${err.message}`);
    }
  }

  /** For what only needs the database: nothing is written once the hub is shutting down. */
  assertNotClosed(): void {
    if (this.closed) throw new WikiError(501, 'wiki_unavailable', 'The hub is shutting down');
  }

  async assertAvailable(): Promise<void> {
    const status = await this.status();
    if (!status.available) throw new WikiError(501, 'wiki_unavailable', status.reason ?? 'The wiki is unavailable');
  }

  /**
   * For the hub's shutdown: refuses what comes after, and returns once the opening and the changes under way are over, so
   * that nothing of the wiki is left running or holding its lock.
   */
  async close(): Promise<void> {
    this.closed = true;
    await this.opening;
    await Promise.allSettled([...this.writing]);
  }

  /** Runs `work` alone (in this process and across processes), after anything left unfinished has been settled. */
  write<T>(work: () => Promise<T>): Promise<T> {
    const running = this.exclusive(work);
    this.writing.add(running);
    // A refused write may still have moved proposals.
    const done = (): void => {
      this.writing.delete(running);
      this.deps.changed();
    };
    running.then(done, done);
    return running;
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    await this.assertAvailable();
    return this.mutex.withLock('wiki', () => withWikiLock(this.deps.files.root, async () => {
      this.deps.git.guard();
      await this.deps.journal.reconcile();
      return work();
    }));
  }

  /** The page as its file says, or null. A change answered as failed is not shown even while its file is still there. */
  readPage(folder: string, pageId: string): PageContent | null {
    const cancelled = this.deps.store.cancellingOperation(folder, pageId);
    const text = cancelled ? cancelled.beforeContent : this.deps.files.read(pagePath(folder, pageId));
    if (text === null) return null;
    try {
      return parsePage(text);
    } catch (err) {
      this.deps.log.warn(`[wiki] ${pagePath(folder, pageId)}: ${(err as Error).message}`);
      throw new WikiError(409, 'page_unreadable', 'The page file cannot be read: its header is broken');
    }
  }

  private rebuildIndex(): void {
    const pages = this.deps.scopes.allFolders().flatMap((folder) => this.readable(folder, () => this.deps.files.listPageIds(folder))
      .flatMap((pageId) => this.readable(pagePath(folder, pageId), () => {
        const page = this.readPage(folder, pageId);
        return page ? [{ folder, pageId, page }] : [];
      })));
    this.deps.index.replaceAll(pages);
  }

  private readable<T>(what: string, read: () => T[]): T[] {
    try {
      return read();
    } catch (err) {
      this.deps.log.warn(`[wiki] ${what} is left out: ${(err as Error).message}`);
      return [];
    }
  }
}
